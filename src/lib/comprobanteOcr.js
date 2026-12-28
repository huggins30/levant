/**
 * Motor OCR en el dispositivo (Web y APK Android via Capacitor WebView)
 * para leer y validar comprobantes de pago (Pago Móvil, Transferencia, Zelle).
 *
 * Usa `tesseract.js` cargado dinámicamente para no penalizar el tamaño inicial
 * del bundle y no requerir API keys ni servicios externos pagos.
 */

export const BANCOS_INFO = [
  { name: 'Banco de Venezuela', code: '0102', aliases: ['banco de venezuela', 'bdvenlinea', 'bdvdigital', 'pagomovilbdv', 'clave movil', 'bdv', 'venezuela'] },
  { name: 'Banesco',            code: '0134', aliases: ['banescomovil', 'banesco pago movil', 'banesco'] },
  { name: 'Mercantil',          code: '0105', aliases: ['mercantil', 'tpago', 't-pago'] },
  { name: 'BBVA Provincial',    code: '0108', aliases: ['bbva provincial', 'provincial', 'dinero rapido', 'dinerorapido', 'bbva'] },
  { name: 'Bicentenario',       code: '0175', aliases: ['banco bicentenario', 'bicentenario'] },
  { name: 'BNC',                code: '0191', aliases: ['banco nacional de credito', 'nacional de credito', 'bnc'] },
  { name: 'Banco Exterior',     code: '0115', aliases: ['banco exterior', 'exterior', 'nexo'] },
  { name: 'Sofitasa',           code: '0137', aliases: ['sofitasa'] },
  { name: 'Fondo Común',        code: '0151', aliases: ['fondo comun', 'bfc'] },
  { name: 'Banplus',            code: '0174', aliases: ['banplus'] },
  { name: '100% Banco',         code: '0156', aliases: ['100% banco', '100%banco', '100 banco', 'cien por ciento'] },
  { name: 'Bancamiga',          code: '0172', aliases: ['bancamiga'] },
  { name: 'Bancaribe',          code: '0114', aliases: ['mi pago bancaribe', 'bancaribe'] },
  { name: 'Plaza Bank',         code: '0138', aliases: ['banco plaza', 'plaza bank', 'plaza'] },
  { name: 'Del Sur',            code: '0157', aliases: ['del sur', 'delsur'] },
  { name: 'BOD',                code: '0116', aliases: ['banco occidental de descuento', 'banco occidental', 'b.o.d', 'bod'] },
  { name: 'Bancrecer',          code: '0168', aliases: ['bancrecer'] },
  { name: 'Banfanb',            code: '0177', aliases: ['banfanb'] },
];

const RECEIPT_KEYWORDS = [
  'pago movil', 'pagomovil', 'transferencia', 'referencia', 'operacion',
  'comprobante', 'exitoso', 'exitosa', 'aprobado', 'aprobada', 'procesado',
  'procesada', 'realizado', 'realizada', 'recibo', 'zelle', 'confirmation',
  'confirmed', 'sent', 'monto', 'importe', 'beneficiario', 'emisor',
  'destino', 'origen', 'concepto', 'transaccion', 'pagado', 'debito',
  'credito', 'bs.', 'ves', 'usd', 'banco', 'fecha', 'hora', 'cedula',
  'telefono', 'cuenta', 'numero de', 'nro', 'total', 'success', 'completed',
];

const FAILURE_KEYWORDS = [
  'rechazado', 'rechazada', 'fallido', 'fallida', 'denegado', 'denegada',
  'fondos insuficientes', 'saldo insuficiente', 'sin saldo', 'declined',
  'failed', 'no procesado', 'no pudo ser procesad', 'error en la operacion',
  'transaccion invalida', 'operacion cancelada', 'cancelado',
];

const SUCCESS_KEYWORDS = [
  'exitoso', 'exitosa', 'aprobado', 'aprobada', 'procesado', 'procesada',
  'realizado', 'realizada', 'completado', 'completada', 'confirmed',
  'sent', 'completed', 'success', 'pago realizado', 'envio exitoso',
];

function stripAccents(str) {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizeAlnum(str) {
  return (str || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Convierte caracteres que el OCR suele confundir (O↔0, I/L↔1, S↔5)
 * para comparar referencias con tolerancia razonable.
 */
function foldOcrConfusables(str) {
  return normalizeAlnum(str)
    .replace(/[OQ]/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/Z/g, '2')
    .replace(/S/g, '5')
    .replace(/B/g, '8');
}

/**
 * Convierte un texto numérico en formato venezolano (1.234,56) o anglosajón (1,234.56)
 * a número flotante.
 */
function parseFlexibleAmount(raw) {
  if (!raw) return null;
  let cleaned = String(raw).replace(/\s+/g, '').replace(/[^0-9.,]/g, '');
  if (!cleaned) return null;

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');

  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      // 1.234,56
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      // 1,234.56
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    const decimals = cleaned.length - lastComma - 1;
    if (decimals === 2 || decimals === 1) {
      cleaned = cleaned.replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (lastDot > -1) {
    const decimals = cleaned.length - lastDot - 1;
    if (decimals === 3 && cleaned.split('.').length > 1) {
      cleaned = cleaned.replace(/\./g, '');
    }
  }

  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? Number(num.toFixed(2)) : null;
}

/**
 * Preprocesa la imagen en canvas (escala óptima + escala de grises + contraste)
 * para mejorar significativamente la lectura OCR de capturas móviles.
 */
async function preprocessImageForOcr(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      try {
        let targetW = img.naturalWidth || img.width;
        let targetH = img.naturalHeight || img.height;

        // Escalar imágenes muy pequeñas hacia arriba y limitar las enormes para velocidad en APK
        if (targetW > 0 && targetW < 900) {
          const scale = Math.min(2, 1100 / targetW);
          targetW = Math.round(targetW * scale);
          targetH = Math.round(targetH * scale);
        } else if (targetW > 1800) {
          const scale = 1800 / targetW;
          targetW = Math.round(targetW * scale);
          targetH = Math.round(targetH * scale);
        }

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(file);
          return;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        // Escala de grises y contraste suave (si la imagen es oscura/modo oscuro, invertir)
        const imageData = ctx.getImageData(0, 0, targetW, targetH);
        const data = imageData.data;
        let totalLum = 0;
        const step = 16; // muestreo rápido
        let samples = 0;
        for (let i = 0; i < data.length; i += 4 * step) {
          totalLum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          samples++;
        }
        const avgLum = samples > 0 ? totalLum / samples : 200;
        const isDarkBg = avgLum < 110;
        const contrast = 1.35;

        for (let i = 0; i < data.length; i += 4) {
          let lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          if (isDarkBg) lum = 255 - lum;
          lum = (lum - 128) * contrast + 128;
          lum = Math.max(0, Math.min(255, lum));
          data[i] = lum;
          data[i + 1] = lum;
          data[i + 2] = lum;
        }
        ctx.putImageData(imageData, 0, 0);

        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(url);
            resolve(blob || file);
          },
          'image/png',
          0.95
        );
      } catch {
        URL.revokeObjectURL(url);
        resolve(file);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };

    img.src = url;
  });
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Busca menciones de bancos en una línea o bloque de texto normalizado.
 * Usa límites de palabra para evitar falsos positivos en alias cortos (ej. 'bod', 'bnc').
 */
function findBanksInNormalizedText(text) {
  const sanitized = (text || '')
    .replace(/republica\s+bolivariana\s+de\s+venezuela/g, ' ');
  const matches = [];

  BANCOS_INFO.forEach((b) => {
    // 1. Buscar por código SUDEBAN de 4 dígitos (tolerando O↔0, I/l↔1)
    const fuzzyCode = b.code
      .split('')
      .map((ch) => (ch === '0' ? '[0o]' : ch === '1' ? '[1il]' : ch))
      .join('');
    const codeRegex = new RegExp(`(?<!\\d)${fuzzyCode}(?!\\d)`, 'gi');
    let cm;
    while ((cm = codeRegex.exec(sanitized)) !== null) {
      matches.push({ name: b.name, code: b.code, index: cm.index, via: 'code' });
    }

    // 2. Buscar por nombre / alias
    b.aliases.forEach((alias) => {
      const pattern = alias.length <= 4
        ? new RegExp(`(?:^|[^a-z0-9])${escapeRegex(alias)}(?:$|[^a-z0-9])`, 'gi')
        : new RegExp(escapeRegex(alias), 'gi');
      let am;
      while ((am = pattern.exec(sanitized)) !== null) {
        matches.push({ name: b.name, code: b.code, index: am.index, via: 'alias' });
      }
    });
  });

  matches.sort((a, b) => a.index - b.index);
  return matches;
}

/**
 * Detecta la lista de menciones colapsando alias/código cercanos de la misma mención
 * (por ejemplo "0102 - Banco de Venezuela" cuenta como 1 mención, no 2).
 */
function collapseNearbyBankMentions(mentions) {
  const collapsed = [];
  for (const m of mentions) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.name === m.name && Math.abs(m.index - prev.index) < 35) {
      continue;
    }
    collapsed.push(m);
  }
  return collapsed;
}

function isExcludedAmountLine(normLine) {
  return /comisi[o0]n|fee|\biva\b|\btasa\b|\bbcv\b|saldo\s*(?:actual|disponible|anterior|restante)|tel[e3]fono|celular|c[e3]dula|\brif\b|referenc[il1]a|operaci[o0]n|\bfecha\b|\bhora\b|n[°º]?\s*cuenta|cuenta\s*(?:origen|destino)/i.test(normLine);
}

/**
 * Extrae campos estructurados del texto leído por OCR.
 */
export function extractPaymentFields(rawText = '') {
  const cleanText = rawText.replace(/\r/g, '\n');
  const norm = stripAccents(cleanText);
  const compactNorm = norm.replace(/\s+/g, ' ');
  const rawLines = cleanText.split('\n').map((l) => l.trim()).filter(Boolean);
  const normLines = rawLines.map((l) => stripAccents(l).replace(/\s+/g, ' ').trim());

  // 1. Puntuación de palabras clave de comprobante
  const keywordsFound = RECEIPT_KEYWORDS.filter((kw) => compactNorm.includes(kw));
  const hasFailure = FAILURE_KEYWORDS.some((kw) => compactNorm.includes(kw));
  const hasSuccess = SUCCESS_KEYWORDS.some((kw) => compactNorm.includes(kw));

  // 2. Detectar bancos: primero por etiqueta (origen / destino), luego por orden de aparición
  const ORIGIN_LABEL_RE = /(?:banco\s*(?:de\s*)?origen|banco\s*emisor|banco\s*que\s*env[i1]a|enviado\s*desde|cuenta\s*(?:de\s*)?origen|cta\.?\s*origen|desde\s+el\s+banco|banco\s*remitente|\borigen\b|\bemisor\b|\bdesde\b)/i;
  const DEST_LABEL_RE = /(?:banco\s*(?:de\s*)?destino|banco\s*receptor|banco\s*que\s*recibe|banco\s*beneficiario|cuenta\s*(?:de\s*)?destino|cta\.?\s*destino|hacia\s+el\s+banco|acreditar\s+en|\bdestino\b|\breceptor\b|\bbeneficiario\b|\bhacia\b)/i;

  let bancoOrigen = null;
  let bancoDestino = null;

  const extractLabeledBank = (lineIdx, labelRe) => {
    const line = normLines[lineIdx];
    const match = line.match(labelRe);
    if (!match) return null;
    // Revisar primero el texto posterior a la etiqueta en la misma línea
    const afterLabel = line.slice((match.index || 0) + match[0].length);
    const sameLineHits = findBanksInNormalizedText(afterLabel);
    if (sameLineHits.length > 0) return sameLineHits[0].name;

    // Si la etiqueta está sola en la línea, revisar hasta las siguientes 2 líneas
    for (let offset = 1; offset <= 2 && lineIdx + offset < normLines.length; offset++) {
      const nextLine = normLines[lineIdx + offset];
      // Evitar saltar dentro de otra etiqueta opuesta
      const opposite = labelRe === ORIGIN_LABEL_RE ? DEST_LABEL_RE : ORIGIN_LABEL_RE;
      if (opposite.test(nextLine)) break;
      const nextHits = findBanksInNormalizedText(nextLine);
      if (nextHits.length > 0) return nextHits[0].name;
    }
    return null;
  };

  for (let i = 0; i < normLines.length; i++) {
    const line = normLines[i];
    if (!bancoOrigen && ORIGIN_LABEL_RE.test(line)) {
      bancoOrigen = extractLabeledBank(i, ORIGIN_LABEL_RE);
    }
    if (!bancoDestino && DEST_LABEL_RE.test(line)) {
      bancoDestino = extractLabeledBank(i, DEST_LABEL_RE);
    }
  }

  const allBankMentions = collapseNearbyBankMentions(findBanksInNormalizedText(compactNorm));
  const bancosDetectados = [];
  allBankMentions.forEach((m) => {
    if (!bancosDetectados.includes(m.name)) bancosDetectados.push(m.name);
  });
  const bankMentionCount = (name) => allBankMentions.filter((m) => m.name === name).length;
  const sameBankHint = /mismo\s*banco|entre\s*cuentas|misma\s*entidad|de\s*bdv\s*a\s*bdv/i.test(compactNorm);

  // Resolver banco que envía (origen) y banco que recibe (destino) con los fallbacks correctos
  if (!bancoOrigen && !bancoDestino) {
    if (bancosDetectados.length >= 2) {
      bancoOrigen = bancosDetectados[0];
      bancoDestino = bancosDetectados[1];
    } else if (bancosDetectados.length === 1) {
      bancoOrigen = bancosDetectados[0];
      if (sameBankHint || bankMentionCount(bancosDetectados[0]) >= 2) {
        bancoDestino = bancosDetectados[0];
      }
    }
  } else if (bancoDestino && !bancoOrigen) {
    const other = bancosDetectados.find((b) => b !== bancoDestino);
    if (other) {
      bancoOrigen = other;
    } else if (sameBankHint || bankMentionCount(bancoDestino) >= 2) {
      bancoOrigen = bancoDestino;
    }
  } else if (bancoOrigen && !bancoDestino) {
    const other = bancosDetectados.find((b) => b !== bancoOrigen);
    if (other) {
      bancoDestino = other;
    } else if (sameBankHint || bankMentionCount(bancoOrigen) >= 2) {
      bancoDestino = bancoOrigen;
    }
  }

  // 3. Método de pago sugerido
  let metodoSugerido = null;
  if (compactNorm.includes('zelle')) {
    metodoSugerido = 'zelle';
  } else if (compactNorm.includes('pago movil') || compactNorm.includes('pagomovil') || compactNorm.includes('tpago') || compactNorm.includes('dinero rapido') || compactNorm.includes('clave movil')) {
    metodoSugerido = 'pago_movil';
  } else if (compactNorm.includes('transferencia')) {
    metodoSugerido = 'transferencia';
  }

  // 4. Extraer referencia (misma línea o siguiente línea, permitiendo espacios/guiones entre dígitos)
  let referencia = null;
  const BAD_REF_WORDS = /^(EXITOS[OA]?|APROBAD[OA]?|PROCESAD[OA]?|REALIZAD[OA]?|MONTO|BANCO|FECHA|PAGO|CLIENTE|ORIGIN|ORIGEN|DESTINO|COMPROBANTE|OPERACION|REFERENCIA|NUMERO|USD|VES|BS|BOLIVARES)$/;
  const REF_LABEL_RE = /(?:n[°ºro.]*\s*(?:de\s*)?referenc[il1]a|numero\s*(?:de\s*)?referenc[il1]a|referenc[il1]a|ref\.?|n[°ºro.]*\s*(?:de\s*)?operaci[o0]n|numero\s*(?:de\s*)?operaci[o0]n|operaci[o0]n|comprobante\s*n[°ºro.]*|n[°ºro.]*\s*secuenc[il1]a|confirmation(?:\s*code|\s*#|\s*id)?|codigo\s*(?:de\s*)?aprobaci[o0]n|\bmemo\b)/i;

  const cleanRefCandidate = (raw) => {
    if (!raw) return null;
    const stripped = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (stripped.length < 4 || stripped.length > 20) return null;
    if (BAD_REF_WORDS.test(stripped)) return null;
    // Debe contener al menos 3 dígitos para considerarse referencia bancaria real
    const digitsCount = (stripped.match(/\d/g) || []).length;
    if (digitsCount < 3) return null;
    const isVePhone = /^(?:0?412|0?414|0?424|0?416|0?426)\d{7}$/.test(stripped);
    if (isVePhone) return null;
    return stripped;
  };

  for (let i = 0; i < normLines.length; i++) {
    const m = normLines[i].match(REF_LABEL_RE);
    if (!m) continue;
    const afterLabel = normLines[i].slice((m.index || 0) + m[0].length);
    const sameLineToken = afterLabel.match(/^\s*[:#\-]?\s*([a-z0-9]+(?:[ -][0-9]+)*)/i);
    if (sameLineToken) {
      const cand = cleanRefCandidate(sameLineToken[1]);
      if (cand) {
        referencia = cand;
        break;
      }
    }
    if (i + 1 < normLines.length) {
      const nextToken = normLines[i + 1].match(/^[:#\-]?\s*([a-z0-9]+(?:[ -][0-9]+)*)/i);
      if (nextToken) {
        const cand = cleanRefCandidate(nextToken[1]);
        if (cand) {
          referencia = cand;
          break;
        }
      }
    }
  }

  // Candidatos numéricos largos (6-16 dígitos, excluyendo teléfonos VE 0412/0414/0424/0416/0426 y cédulas)
  const digitCandidates = [];
  const digitRegex = /\b\d{6,16}\b/g;
  const textWithoutCedulas = cleanText.replace(/[VEJG]\s*-?\s*\d{6,9}/gi, ' ').replace(/[ -](?=\d)/g, '');
  let dm;
  while ((dm = digitRegex.exec(textWithoutCedulas)) !== null) {
    const val = dm[0];
    const isVePhone = /^(?:0?412|0?414|0?424|0?416|0?426)\d{7}$/.test(val);
    if (!isVePhone && !digitCandidates.includes(val)) {
      digitCandidates.push(val);
    }
  }
  if (!referencia && digitCandidates.length > 0) {
    // Preferir referencias de 6 a 12 dígitos
    referencia = digitCandidates.find((d) => d.length >= 6 && d.length <= 12) || digitCandidates[0];
  }

  // 5. Extraer montos (Bs y USD) priorizando líneas etiquetadas de monto principal y evitando comisiones/saldo
  const montosBsLabeled = [];
  const montosBs = [];
  const montosUsd = [];
  const todosMontos = [];

  const addUnique = (arr, val) => {
    if (val !== null && !arr.includes(val)) arr.push(val);
  };

  const AMOUNT_NUM_RE = /(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+[.,]\d{1,2})/;
  const BS_TOKEN_RE = /(?:bs\.?[sd]?|b5\.?|8s\.?|ves|bolivares)/i;
  const MAIN_AMT_LABEL_RE = /(?:monto(?:\s*en\s*bs\.?)?|importe|total(?:\s*pagado)?|cantidad|pagado|debitado|amount)/i;

  for (let i = 0; i < normLines.length; i++) {
    const line = normLines[i];
    const rawLine = rawLines[i];
    if (isExcludedAmountLine(line)) continue;

    // A. Línea con etiqueta de monto principal ("Monto: Bs. 250,00" o "Monto:\n250,00")
    if (MAIN_AMT_LABEL_RE.test(line)) {
      const mLabel = line.match(MAIN_AMT_LABEL_RE);
      const after = line.slice((mLabel.index || 0) + mLabel[0].length);
      const amtSame = after.match(AMOUNT_NUM_RE);
      if (amtSame) {
        const val = parseFlexibleAmount(amtSame[1]);
        if (val !== null) {
          addUnique(todosMontos, val);
          if (metodoSugerido === 'zelle' || /\$|\busd\b/i.test(rawLine)) addUnique(montosUsd, val);
          else addUnique(montosBsLabeled, val);
        }
      } else if (i + 1 < normLines.length && !isExcludedAmountLine(normLines[i + 1])) {
        const amtNext = normLines[i + 1].match(AMOUNT_NUM_RE);
        if (amtNext) {
          const val = parseFlexibleAmount(amtNext[1]);
          if (val !== null) {
            addUnique(todosMontos, val);
            if (metodoSugerido === 'zelle' || /\$|\busd\b/i.test(rawLines[i + 1])) addUnique(montosUsd, val);
            else addUnique(montosBsLabeled, val);
          }
        }
      }
    }

    // B. Monto explícito en Bs / VES en línea no excluida
    if (BS_TOKEN_RE.test(line)) {
      const bsPre = line.match(/(?:bs\.?[sd]?|b5\.?|8s\.?|ves|bolivares)\s*[:.]?\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)/i);
      const bsPost = line.match(/(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)\s*(?:bs\.?[sd]?|b5\.?|8s\.?|ves|bolivares)/i);
      const rawAmt = bsPre?.[1] || bsPost?.[1];
      if (rawAmt) {
        const val = parseFlexibleAmount(rawAmt);
        if (val !== null) {
          addUnique(montosBs, val);
          addUnique(todosMontos, val);
        }
      }
    }
  }

  // C. Fallback global de Bs / USD en todo el texto (por si el OCR partió los símbolos)
  const bsRegex = /(?:bs\.?[sd]?|ves|bolivares)\s*[:.]?\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)/gi;
  let bm;
  while ((bm = bsRegex.exec(norm)) !== null) {
    const val = parseFlexibleAmount(bm[1]);
    if (val !== null) {
      addUnique(montosBs, val);
      addUnique(todosMontos, val);
    }
  }
  const bsAfterRegex = /(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)\s*(?:bs\.?[sd]?|ves|bolivares)/gi;
  while ((bm = bsAfterRegex.exec(norm)) !== null) {
    const val = parseFlexibleAmount(bm[1]);
    if (val !== null) {
      addUnique(montosBs, val);
      addUnique(todosMontos, val);
    }
  }

  const usdRegex = /(?:\$|usd)\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)/gi;
  let um;
  while ((um = usdRegex.exec(cleanText)) !== null) {
    const val = parseFlexibleAmount(um[1]);
    if (val !== null) {
      addUnique(montosUsd, val);
      addUnique(todosMontos, val);
    }
  }
  const usdAfterRegex = /(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)\s*(?:usd|dolares)/gi;
  while ((um = usdAfterRegex.exec(norm)) !== null) {
    const val = parseFlexibleAmount(um[1]);
    if (val !== null) {
      addUnique(montosUsd, val);
      addUnique(todosMontos, val);
    }
  }

  // Combinar montos Bs dando prioridad a los etiquetados como monto principal
  const allMontosBs = [...montosBsLabeled];
  montosBs.forEach((v) => addUnique(allMontosBs, v));

  // 6. Extraer fecha
  const dateMatch = cleanText.match(/\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}[/-]\d{1,2}[/-]\d{1,2})\b/);
  const fecha = dateMatch ? dateMatch[1] : null;

  // 7. Determinar si parece un comprobante real
  const esComprobante =
    keywordsFound.length >= 2 ||
    (keywordsFound.length >= 1 && (Boolean(referencia) || todosMontos.length > 0 || bancosDetectados.length > 0)) ||
    (Boolean(referencia) && todosMontos.length > 0 && bancosDetectados.length > 0);

  return {
    rawText: cleanText.trim(),
    esComprobante,
    keywordsCount: keywordsFound.length,
    transaccionFallida: hasFailure && !hasSuccess,
    transaccionExitosa: hasSuccess,
    metodoSugerido,
    referencia,
    candidatosReferencia: digitCandidates,
    bancoOrigen,
    bancoDestino,
    bancosDetectados,
    montosBs: allMontosBs,
    montosUsd,
    todosMontos,
    montoBs: allMontosBs[0] ?? null,
    montoUsd: montosUsd[0] ?? null,
    fecha,
  };
}

/**
 * Ejecuta OCR en la imagen del comprobante usando `tesseract.js`.
 */
export async function analyzePaymentReceipt(file, onProgress) {
  if (!file) {
    throw new Error('No se proporcionó ninguna imagen.');
  }
  if (!file.type || !file.type.startsWith('image/')) {
    return {
      skipped: true,
      reason: 'Solo se puede leer automáticamente imágenes (JPG, PNG, WEBP).',
    };
  }

  onProgress?.({ stage: 'Preparando imagen...', progress: 5 });
  const processed = await preprocessImageForOcr(file);

  onProgress?.({ stage: 'Cargando lector OCR...', progress: 12 });
  const { createWorker } = await import('tesseract.js');

  let worker = null;
  try {
    worker = await createWorker('spa+eng', 1, {
      logger: (m) => {
        if (!onProgress) return;
        if (m.status === 'loading tesseract core' || m.status === 'initializing tesseract') {
          onProgress({ stage: 'Iniciando motor OCR...', progress: Math.round(15 + (m.progress || 0) * 15) });
        } else if (m.status === 'loading language traineddata' || m.status === 'initializing api') {
          onProgress({ stage: 'Descargando idioma español...', progress: Math.round(30 + (m.progress || 0) * 20) });
        } else if (m.status === 'recognizing text') {
          onProgress({ stage: 'Leyendo datos del comprobante...', progress: Math.round(50 + (m.progress || 0) * 48) });
        }
      },
    });

    const { data } = await worker.recognize(processed);
    const extracted = extractPaymentFields(data?.text || '');
    onProgress?.({ stage: 'Lectura completada', progress: 100 });

    return {
      skipped: false,
      confidence: typeof data?.confidence === 'number' ? Math.round(data.confidence) : 0,
      ...extracted,
    };
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Compara una referencia ingresada contra el texto OCR (con tolerancia a confusiones 0/O, 1/I).
 */
function referenceMatchesOcr(userRef, ocr) {
  const cleanUser = normalizeAlnum(userRef);
  if (!cleanUser) return false;
  const foldUser = foldOcrConfusables(cleanUser);

  const hayRaw = normalizeAlnum(ocr.rawText);
  const hayFold = foldOcrConfusables(ocr.rawText);

  if (hayRaw.includes(cleanUser) || hayFold.includes(foldUser)) return true;

  // Permitir coincidencia de los últimos 4 a 6 dígitos si el comprobante muestra la referencia completa
  if (foldUser.length >= 4) {
    const suffixLen = Math.min(6, foldUser.length);
    const suffix = foldUser.slice(-suffixLen);
    const allRefs = [ocr.referencia, ...(ocr.candidatosReferencia || [])].filter(Boolean);
    if (allRefs.some((r) => foldOcrConfusables(r).endsWith(suffix) || suffix.endsWith(foldOcrConfusables(r).slice(-4)))) {
      return true;
    }
  }

  return false;
}

/**
 * Valida los datos leídos del comprobante contra lo ingresado por el usuario en el formulario.
 */
export function validateReceiptAgainstForm(ocr, form = {}) {
  if (!ocr) {
    return { status: 'idle', checks: [], canSubmit: false, summary: '' };
  }
  if (ocr.skipped) {
    return {
      status: 'warning',
      checks: [{ level: 'warn', label: ocr.reason }],
      canSubmit: true,
      summary: 'Verificación OCR omitida (no es imagen).',
    };
  }

  const checks = [];
  let hasError = false;
  let hasWarning = false;

  // 1. ¿Es realmente un comprobante?
  if (!ocr.rawText || ocr.rawText.length < 12) {
    hasError = true;
    checks.push({
      level: 'error',
      label: 'No se pudo leer texto legible en la imagen. Sube una captura nítida del comprobante.',
    });
  } else if (!ocr.esComprobante) {
    hasError = true;
    checks.push({
      level: 'error',
      label: 'La imagen no parece un comprobante de pago válido (no se detectaron datos bancarios, referencia ni monto).',
    });
  } else {
    checks.push({
      level: 'ok',
      label: `Comprobante reconocido${ocr.fecha ? ` (Fecha: ${ocr.fecha})` : ''}`,
    });
  }

  // 2. ¿Transacción rechazada o fallida?
  if (ocr.transaccionFallida) {
    hasError = true;
    checks.push({
      level: 'error',
      label: 'El comprobante indica una operación rechazada, fallida o sin fondos.',
    });
  } else if (ocr.transaccionExitosa) {
    checks.push({
      level: 'ok',
      label: 'Estado exitoso / aprobado detectado en la captura',
    });
  }

  // 3. Validación de referencia
  const userRef = (form.referencia || '').trim();
  if (userRef) {
    if (referenceMatchesOcr(userRef, ocr)) {
      checks.push({
        level: 'ok',
        label: `Referencia "${userRef}" coincide con la imagen`,
      });
    } else if (ocr.referencia) {
      hasError = true;
      checks.push({
        level: 'error',
        label: `La referencia "${userRef}" NO coincide con la leída en la imagen ("${ocr.referencia}").`,
      });
    } else {
      hasWarning = true;
      checks.push({
        level: 'warn',
        label: `No se confirmó la referencia "${userRef}" en la imagen. Verifica que sea legible.`,
      });
    }
  } else if (ocr.referencia) {
    hasWarning = true;
    checks.push({
      level: 'warn',
      label: `Referencia detectada: ${ocr.referencia}`,
    });
  }

  // 4. Bancos: el usuario los selecciona manualmente (no se autocompletan ni se validan aquí)

  // 5. Validación de monto (Bs / USD)
  const userBs = form.montoBs ? parseFloat(form.montoBs) : null;
  const userUsd = form.montoUsd ? parseFloat(form.montoUsd) : null;

  if (userBs && Number.isFinite(userBs) && ocr.montosBs?.length > 0) {
    const matchesBs = ocr.montosBs.some((m) => Math.abs(m - userBs) <= Math.max(0.1, userBs * 0.01));
    if (matchesBs) {
      checks.push({
        level: 'ok',
        label: `Monto Bs. ${userBs.toFixed(2)} coincide con el comprobante`,
      });
    } else {
      hasError = true;
      checks.push({
        level: 'error',
        label: `El monto Bs. ${userBs.toFixed(2)} NO coincide con lo leído (Bs. ${ocr.montosBs.map((m) => m.toFixed(2)).join(' / ')}).`,
      });
    }
  } else if (form.metodo === 'zelle' && userUsd && Number.isFinite(userUsd) && ocr.montosUsd?.length > 0) {
    const matchesUsd = ocr.montosUsd.some((m) => Math.abs(m - userUsd) <= 0.05);
    if (matchesUsd) {
      checks.push({
        level: 'ok',
        label: `Monto Zelle $${userUsd.toFixed(2)} coincide con el comprobante`,
      });
    } else {
      hasError = true;
      checks.push({
        level: 'error',
        label: `El monto $${userUsd.toFixed(2)} NO coincide con lo leído en Zelle ($${ocr.montosUsd.map((m) => m.toFixed(2)).join(' / ')}).`,
      });
    }
  } else if (ocr.montoBs || ocr.montoUsd) {
    const parts = [];
    if (ocr.montoBs) parts.push(`Bs. ${ocr.montoBs.toFixed(2)}`);
    if (ocr.montoUsd) parts.push(`$${ocr.montoUsd.toFixed(2)} USD`);
    checks.push({
      level: 'ok',
      label: `Monto detectado en imagen: ${parts.join(' / ')}`,
    });
  }

  // 6. Resultado final
  const status = hasError ? 'invalid' : hasWarning ? 'warning' : 'valid';
  const summary =
    status === 'valid'
      ? 'Comprobante válido ✓'
      : status === 'warning'
        ? 'Revisar datos detectados'
        : 'Comprobante no válido';

  return {
    status,
    checks,
    canSubmit: !hasError,
    summary,
  };
}
