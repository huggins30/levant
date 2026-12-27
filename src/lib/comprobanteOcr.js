/**
 * Motor OCR en el dispositivo (Web y APK Android via Capacitor WebView)
 * para leer y validar comprobantes de pago (Pago Móvil, Transferencia, Zelle).
 *
 * Usa `tesseract.js` cargado dinámicamente para no penalizar el tamaño inicial
 * del bundle y no requerir API keys ni servicios externos pagos.
 */

export const BANCOS_INFO = [
  { name: 'Banco de Venezuela', code: '0102', aliases: ['banco de venezuela', 'bdv', 'venezuela', 'pagomovilbdv', 'clave movil'] },
  { name: 'Banesco',            code: '0134', aliases: ['banesco', 'banescomovil'] },
  { name: 'Mercantil',          code: '0105', aliases: ['mercantil', 'tpago'] },
  { name: 'BBVA Provincial',    code: '0108', aliases: ['bbva provincial', 'provincial', 'bbva', 'dinero rapido'] },
  { name: 'Bicentenario',       code: '0175', aliases: ['bicentenario', 'banco bicentenario'] },
  { name: 'BNC',                code: '0191', aliases: ['banco nacional de credito', 'nacional de credito', 'bnc'] },
  { name: 'Banco Exterior',     code: '0115', aliases: ['banco exterior', 'exterior'] },
  { name: 'Sofitasa',           code: '0137', aliases: ['sofitasa'] },
  { name: 'Fondo Común',        code: '0151', aliases: ['fondo comun', 'bfc'] },
  { name: 'Banplus',            code: '0174', aliases: ['banplus'] },
  { name: '100% Banco',         code: '0156', aliases: ['100% banco', '100%banco', '100 banco', 'cien por ciento'] },
  { name: 'Bancamiga',          code: '0172', aliases: ['bancamiga'] },
  { name: 'Bancaribe',          code: '0114', aliases: ['bancaribe', 'mi pago bancaribe'] },
  { name: 'Plaza Bank',         code: '0138', aliases: ['banco plaza', 'plaza bank', 'plaza'] },
  { name: 'Del Sur',            code: '0157', aliases: ['del sur', 'delsur'] },
  { name: 'BOD',                code: '0116', aliases: ['bod', 'banco occidental'] },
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

/**
 * Extrae campos estructurados del texto leído por OCR.
 */
export function extractPaymentFields(rawText = '') {
  const cleanText = rawText.replace(/\r/g, '\n');
  const norm = stripAccents(cleanText);
  const compactNorm = norm.replace(/\s+/g, ' ');

  // 1. Puntuación de palabras clave de comprobante
  const keywordsFound = RECEIPT_KEYWORDS.filter((kw) => compactNorm.includes(kw));
  const hasFailure = FAILURE_KEYWORDS.some((kw) => compactNorm.includes(kw));
  const hasSuccess = SUCCESS_KEYWORDS.some((kw) => compactNorm.includes(kw));

  // 2. Detectar bancos por nombre/alias o código SUDEBAN de 4 dígitos
  const bancosDetectados = [];
  const addedBanks = new Set();
  BANCOS_INFO.forEach((b) => {
    const aliasHit = b.aliases.some((a) => compactNorm.includes(a));
    const codeRegex = new RegExp(`\\b${b.code}\\b`);
    const codeHit = codeRegex.test(compactNorm);
    if ((aliasHit || codeHit) && !addedBanks.has(b.name)) {
      addedBanks.add(b.name);
      bancosDetectados.push({
        name: b.name,
        code: b.code,
        index: aliasHit
          ? Math.min(...b.aliases.map((a) => compactNorm.indexOf(a)).filter((i) => i >= 0))
          : compactNorm.search(codeRegex),
      });
    }
  });
  bancosDetectados.sort((a, b) => a.index - b.index);

  // 3. Método de pago sugerido
  let metodoSugerido = null;
  if (compactNorm.includes('zelle')) {
    metodoSugerido = 'zelle';
  } else if (compactNorm.includes('pago movil') || compactNorm.includes('pagomovil')) {
    metodoSugerido = 'pago_movil';
  } else if (compactNorm.includes('transferencia')) {
    metodoSugerido = 'transferencia';
  }

  // 4. Extraer referencia (etiquetada primero, luego candidatos numéricos)
  let referencia = null;
  const refPatterns = [
    /(?:nro\.?\s*(?:de\s*)?referencia|numero\s*(?:de\s*)?referencia|referencia|ref\.?|nro\.?\s*(?:de\s*)?operacion|numero\s*(?:de\s*)?operacion|operacion|comprobante\s*nro\.?|confirmation(?:\s*code|\s*#|\s*id)?|memo)\s*[:#\-]?\s*([A-Z0-9]{4,20})/gi,
  ];
  for (const regex of refPatterns) {
    let m;
    while ((m = regex.exec(norm)) !== null) {
      const candidate = normalizeAlnum(m[1]);
      // Ignorar palabras sueltas que no parecen referencia
      if (candidate.length >= 4 && !/^(EXITOS|APROBA|PROCES|MONTO|BANCO|FECHA|PAGO|CLIENTE)$/.test(candidate)) {
        referencia = candidate;
        break;
      }
    }
    if (referencia) break;
  }

  // Candidatos numéricos largos (6-16 dígitos, excluyendo teléfonos VE 0412/0414/0424/0416/0426)
  const digitCandidates = [];
  const digitRegex = /\b\d{6,16}\b/g;
  let dm;
  while ((dm = digitRegex.exec(cleanText.replace(/[ -](?=\d)/g, ''))) !== null) {
    const val = dm[0];
    const isVePhone = /^(?:0?412|0?414|0?424|0?416|0?426)\d{7}$/.test(val);
    if (!isVePhone) {
      digitCandidates.push(val);
    }
  }
  if (!referencia && digitCandidates.length > 0) {
    // Preferir referencias de 6 a 12 dígitos
    referencia = digitCandidates.find((d) => d.length >= 6 && d.length <= 12) || digitCandidates[0];
  }

  // 5. Extraer montos (Bs y USD)
  const montosBs = [];
  const montosUsd = [];
  const todosMontos = [];

  const bsRegex = /(?:bs\.?[sd]?|ves|bolivares)\s*[:.]?\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)/gi;
  let bm;
  while ((bm = bsRegex.exec(norm)) !== null) {
    const val = parseFlexibleAmount(bm[1]);
    if (val !== null) {
      montosBs.push(val);
      todosMontos.push(val);
    }
  }
  // Formato inverso: 123,45 Bs
  const bsAfterRegex = /(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)\s*(?:bs\.?[sd]?|ves|bolivares)/gi;
  while ((bm = bsAfterRegex.exec(norm)) !== null) {
    const val = parseFlexibleAmount(bm[1]);
    if (val !== null && !montosBs.includes(val)) {
      montosBs.push(val);
      todosMontos.push(val);
    }
  }

  const usdRegex = /(?:\$|usd)\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)/gi;
  let um;
  while ((um = usdRegex.exec(cleanText)) !== null) {
    const val = parseFlexibleAmount(um[1]);
    if (val !== null) {
      montosUsd.push(val);
      todosMontos.push(val);
    }
  }
  const usdAfterRegex = /(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)\s*(?:usd|dolares)/gi;
  while ((um = usdAfterRegex.exec(norm)) !== null) {
    const val = parseFlexibleAmount(um[1]);
    if (val !== null && !montosUsd.includes(val)) {
      montosUsd.push(val);
      todosMontos.push(val);
    }
  }

  // Fallback monto etiquetado ("Monto: 1.250,00") sin símbolo explícito
  const labeledAmtRegex = /(?:monto|importe|total|cantidad|pagado|amount)\s*[:\-]?\s*(\d{1,3}(?:[.,]\d{3})*[.,]\d{2}|\d+[.,]\d{2})/gi;
  let lm;
  while ((lm = labeledAmtRegex.exec(norm)) !== null) {
    const val = parseFlexibleAmount(lm[1]);
    if (val !== null && !todosMontos.includes(val)) {
      todosMontos.push(val);
      if (metodoSugerido === 'zelle') montosUsd.push(val);
      else montosBs.push(val);
    }
  }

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
    bancosDetectados: bancosDetectados.map((b) => b.name),
    montosBs,
    montosUsd,
    todosMontos,
    montoBs: montosBs[0] ?? null,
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

  // 4. Validación de bancos (Pago Móvil / Transferencia)
  const needsBanks = form.metodo === 'pago_movil' || form.metodo === 'transferencia';
  if (needsBanks && ocr.bancosDetectados?.length > 0) {
    const selected = [form.bancoOrigen, form.bancoDestino].filter(Boolean);
    if (selected.length > 0) {
      const anyMatch = selected.some((b) => ocr.bancosDetectados.includes(b));
      if (anyMatch) {
        checks.push({
          level: 'ok',
          label: `Banco detectado: ${ocr.bancosDetectados.join(' · ')}`,
        });
      } else {
        hasWarning = true;
        checks.push({
          level: 'warn',
          label: `En la imagen se lee "${ocr.bancosDetectados.join(', ')}" y seleccionaste "${selected.join(' → ')}". Verifica que sean correctos.`,
        });
      }
    } else {
      checks.push({
        level: 'ok',
        label: `Banco(s) detectado(s): ${ocr.bancosDetectados.join(' · ')}`,
      });
    }
  }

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
