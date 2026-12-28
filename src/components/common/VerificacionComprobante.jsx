import { useState } from 'react';
import './VerificacionComprobante.css';

/**
 * Panel reutilizable que muestra el progreso de lectura OCR y el resultado de
 * validación del comprobante de pago (Web y APK).
 */
export default function VerificacionComprobante({
  scanning = false,
  progress = { stage: '', progress: 0 },
  ocrResult = null,
  validation = null,
  error = null,
  autoFilledFields = [],
  onApplyDetected = null,
  onRetry = null,
}) {
  const [showRawText, setShowRawText] = useState(false);

  if (!scanning && !ocrResult && !error) return null;

  if (scanning) {
    return (
      <div className="vc-box vc-box--scanning" role="status" aria-live="polite">
        <div className="vc-header">
          <span className="vc-spinner" />
          <div className="vc-header-text">
            <strong>Analizando comprobante de pago...</strong>
            <span>{progress.stage || 'Leyendo texto de la imagen...'} ({progress.progress || 0}%)</span>
          </div>
        </div>
        <div className="vc-progress-track">
          <div
            className="vc-progress-bar"
            style={{ width: `${Math.max(5, Math.min(100, progress.progress || 0))}%` }}
          />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="vc-box vc-box--invalid" role="alert">
        <div className="vc-header">
          <span className="vc-status-icon">⚠️</span>
          <div className="vc-header-text">
            <strong>No se pudo analizar la imagen</strong>
            <span>{error}</span>
          </div>
          {onRetry && (
            <button type="button" className="vc-retry-btn" onClick={onRetry}>
              Reintentar
            </button>
          )}
        </div>
      </div>
    );
  }

  const status = validation?.status || 'warning';
  const statusIcon = status === 'valid' ? '✅' : status === 'warning' ? '⚠️' : '❌';
  const hasDetected = Boolean(
    ocrResult &&
      !ocrResult.skipped &&
      (ocrResult.referencia || ocrResult.montoBs || ocrResult.montoUsd)
  );

  return (
    <div className={`vc-box vc-box--${status}`} role="status" aria-live="polite">
      <div className="vc-header">
        <span className="vc-status-icon">{statusIcon}</span>
        <div className="vc-header-text">
          <strong>{validation?.summary || 'Verificación del comprobante'}</strong>
          {ocrResult?.confidence > 0 && (
            <span>Confianza OCR: {ocrResult.confidence}%</span>
          )}
        </div>
        {onApplyDetected && hasDetected && (
          <button type="button" className="vc-apply-btn" onClick={onApplyDetected}>
            Volver a aplicar
          </button>
        )}
      </div>

      {/* Confirmación de campos asignados automáticamente al formulario */}
      {autoFilledFields?.length > 0 && (
        <div className="vc-autofilled-note">
          ✓ Asignado al formulario: <strong>{autoFilledFields.join(', ')}</strong>
        </div>
      )}

      {/* Resumen compacto de datos extraídos */}
      {hasDetected && (
        <div className="vc-chips">
          {ocrResult.referencia && (
            <span className="vc-chip">Ref: <strong>{ocrResult.referencia}</strong></span>
          )}
          {ocrResult.montoBs !== null && ocrResult.montoBs !== undefined && (
            <span className="vc-chip">Bs. <strong>{ocrResult.montoBs.toFixed(2)}</strong></span>
          )}
          {ocrResult.montoUsd !== null && ocrResult.montoUsd !== undefined && (
            <span className="vc-chip">USD <strong>${ocrResult.montoUsd.toFixed(2)}</strong></span>
          )}
          {ocrResult.fecha && (
            <span className="vc-chip">📅 {ocrResult.fecha}</span>
          )}
        </div>
      )}

      {/* Checklist de verificación */}
      {validation?.checks?.length > 0 && (
        <ul className="vc-checks">
          {validation.checks.map((chk, idx) => (
            <li key={idx} className={`vc-check vc-check--${chk.level}`}>
              <span>{chk.level === 'ok' ? '✓' : chk.level === 'warn' ? '!' : '✗'}</span>
              <span>{chk.label}</span>
            </li>
          ))}
        </ul>
      )}

      {/* Desplegable para depuración / revisión del texto leído */}
      {ocrResult?.rawText && (
        <div className="vc-raw-wrap">
          <button
            type="button"
            className="vc-raw-toggle"
            onClick={() => setShowRawText((prev) => !prev)}
          >
            {showRawText ? 'Ocultar texto leído ▲' : 'Ver texto leído de la imagen ▼'}
          </button>
          {showRawText && (
            <pre className="vc-raw-text">{ocrResult.rawText}</pre>
          )}
        </div>
      )}
    </div>
  );
}
