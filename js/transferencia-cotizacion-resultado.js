// Compartido por el formulario y la página de resultado. Si se corta la conexión,
// el detalle y el reintento funcionan sin descargar una segunda página.
window.TransferenciaResultado = (() => {
  'use strict';

  const storageKey = 'transferenciaQuoteResult';
  const byId = id => document.getElementById(id);
  let current = null;
  let sending = false;
  const defaultTitle = byId('transferencia-title')?.textContent;

  function readSession() {
    try {
      const state = JSON.parse(window.sessionStorage.getItem(storageKey));
      const quote = state?.quote;
      if (typeof state?.saved === 'boolean' &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(quote?.requestId) &&
          ['Auto', 'Moto'].includes(quote.typeLabel) && typeof quote.includeBreakdown === 'boolean') {
        return state;
      }
    } catch {
      // Una sesión bloqueada o dañada no debe impedir calcular.
    }
    return null;
  }

  function storeSession(state) {
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }

  async function saveQuote(quote) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/api/transferencia/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(quote),
        signal: controller.signal
      });
      if (response.status === 429) {
        const data = await response.json().catch(() => ({}));
        const minutes = Number(/Esperá (\d+) minuto/.exec(data?.error)?.[1]) || 1;
        return { retryAfter: Date.now() + Math.min(minutes, 15) * 60000 };
      }
      if ([400, 409, 422].includes(response.status)) return { rejected: response.status };
      if (!response.ok) return {};
      const data = await response.json();
      return { saved: data?.ok === true && Number.isSafeInteger(data.id) && data.id > 0 };
    } catch {
      return {};
    } finally {
      clearTimeout(timer);
    }
  }

  function trackReceipt(quote) {
    // Solo un identificador aleatorio y etiquetas fijas. Nunca teléfono, precio ni fechas.
    try {
      window.gtag?.('event', 'conversion', {
        send_to: 'AW-18100857997/wTOLCMunu6AcEI3ZlLdD',
        transaction_id: quote.requestId
      });
    } catch { /* La medición es opcional. */ }
    try {
      window.trackLead?.('cotizador_transferencia', quote.typeLabel === 'Moto' ? 'Transferencia: Moto' : 'Transferencia: Auto');
    } catch { /* La medición es opcional. */ }
  }

  function whatsappHref(quote) {
    const lines = [
      'Hola, Sonia. Quiero consultar por una transferencia.',
      'Vehículo: ' + quote.typeLabel,
      'Domicilio en Misiones: ' + quote.misionesLabel,
      'Precio de compra: ' + quote.priceFormatted,
      'Firma del vendedor: ' + quote.ageLabel,
      'Firma del comprador: ' + quote.buyerSignatureLabel
    ];
    if (quote.quoteVersion === 2) {
      lines.push('Modalidad: ' + modeLabel(quote));
      if (quote.registryValue) lines.push('Valuación DNRPA: $' + quote.registryValue);
      if (quote.acaraValue) lines.push('Valuación ACARA: $' + quote.acaraValue);
    }
    if (quote.includeBreakdown) {
      lines.push(
        'Formulario, escribanía y honorarios: ' + quote.serviceFeeFormatted,
        'Registro: ' + quote.registryAmountFormatted,
        'Sellado con intereses y multas: ' + quote.stampedTotalFormatted,
        'Total estimado: ' + quote.totalFormatted,
        '¿Podés confirmar el importe con la documentación?'
      );
    } else if (quote.misionesResident) {
      lines.push('¿Podés revisar mi caso y confirmar los gastos?');
    } else {
      lines.push('¿Podés cotizar para otra provincia?');
    }
    return 'https://wa.me/543743668039?text=' + encodeURIComponent(lines.join('\n'));
  }

  function modeLabel(quote) {
    if (!quote.misionesResident) return 'A confirmar';
    if (quote.registryMode === 'runa') return 'RUNA remoto';
    return quote.registryMode === 'special' ? 'Caso especial' : 'Ordinaria';
  }

  function render(state) {
    const root = byId('transferencia-result');
    const formCard = byId('transferencia-form-card');
    root.hidden = false;
    if (formCard) formCard.hidden = true;
    byId('transferencia-title').textContent = 'Tu consulta de transferencia';
    if (!state) {
      root.innerHTML = '<p>En esta pestaña no hay una cotización disponible.</p><a class="btn btn-dark" href="cotizar-transferencia">Cotizar transferencia</a>';
      return;
    }

    // Plantilla estática. Los valores del usuario y de la sesión van por textContent.
    root.innerHTML = `
      <div class="quote-breakdown-total" id="transferencia-total"><span>Total estimado</span><strong id="breakdown-total"></strong></div>
      <p id="transferencia-disclaimer"></p>
      <div class="quote-receipt" id="quote-receipt">
        <p id="quote-status" role="status" tabindex="-1"></p>
        <button type="button" class="btn btn-dark" id="quote-retry">Reintentar envío</button>
      </div>
      <div class="quote-actions"><a id="transferencia-whatsapp" class="btn btn-service-start" target="_blank" rel="noopener noreferrer">Consultar con Sonia por WhatsApp</a></div>
      <div id="transferencia-breakdown" class="quote-breakdown">
        <h2>Detalle del cálculo</h2>
        <div class="quote-breakdown-row"><span>Formulario, escribanía y honorarios</span><strong id="breakdown-service-fee"></strong></div>
        <div><div class="quote-breakdown-row"><span>Registro</span><strong id="breakdown-registry"></strong></div>
          <p class="quote-breakdown-note" id="breakdown-registry-note"></p></div>
        <div class="quote-breakdown-group">
          <div class="quote-breakdown-row quote-breakdown-row--section"><span>Sellado</span><strong id="breakdown-stamped-total"></strong></div>
          <div class="quote-breakdown-subrows">
            <div class="quote-breakdown-row"><span>Sellos</span><strong id="breakdown-stamps"></strong></div>
            <div class="quote-breakdown-row"><span>Intereses</span><strong id="breakdown-interest"></strong></div>
            <div class="quote-breakdown-row"><span>Multa</span><strong id="breakdown-penalty"></strong></div>
          </div>
          <p class="quote-breakdown-note" id="breakdown-sellado-note"></p>
        </div>
        <p class="form-helper">El importe puede variar por la valuación del vehículo, cambios de aranceles, certificaciones o cédulas adicionales.</p>
      </div>
      <details><summary>Datos de la consulta</summary><dl class="quote-summary-list">
        <div><dt>Vehículo</dt><dd id="summary-type"></dd></div>
        <div><dt>Modalidad</dt><dd id="summary-mode"></dd></div>
        <div><dt>Domicilio en Misiones</dt><dd id="summary-misiones"></dd></div>
        <div><dt>Precio de compra</dt><dd id="summary-price"></dd></div>
        <div><dt>WhatsApp</dt><dd id="summary-client-whatsapp"></dd></div>
        <div><dt>Firma del vendedor</dt><dd id="summary-age"></dd></div>
        <div><dt>Firma del comprador</dt><dd id="summary-buyer-signature"></dd></div>
      </dl></details>
      <a href="cotizar-transferencia" id="transferencia-reset-link">Hacer otra cotización</a>
    `;

    const { quote, saved } = state;
    byId('transferencia-total').hidden = !quote.includeBreakdown;
    byId('transferencia-breakdown').hidden = !quote.includeBreakdown;
    const fields = {
      'transferencia-disclaimer': quote.disclaimer,
      'summary-type': quote.typeLabel,
      'summary-mode': modeLabel(quote),
      'summary-misiones': quote.misionesLabel,
      'summary-price': quote.priceFormatted,
      'summary-client-whatsapp': quote.clientWhatsapp,
      'summary-age': quote.ageLabel,
      'summary-buyer-signature': quote.buyerSignatureLabel,
      'breakdown-total': quote.totalFormatted,
      'breakdown-service-fee': quote.serviceFeeFormatted,
      'breakdown-registry': quote.registryAmountFormatted,
      'breakdown-registry-note': quote.registryNote,
      'breakdown-stamped-total': quote.stampedTotalFormatted,
      'breakdown-stamps': quote.stampsFormatted,
      'breakdown-interest': quote.interestFormatted,
      'breakdown-penalty': quote.penaltyFormatted,
      'breakdown-sellado-note': quote.selladoNote
    };
    for (const [id, value] of Object.entries(fields)) byId(id).textContent = value || '–';
    byId('transferencia-whatsapp').href = whatsappHref(quote);
    byId('quote-receipt').classList.toggle('is-saved', saved);
    byId('quote-status').textContent = saved
      ? 'Recibimos tu consulta. Para seguir con el trámite, escribile a Sonia.'
      : 'No pudimos confirmar que la gestoría haya recibido tu consulta. Podés reintentar el envío o escribirle a Sonia por WhatsApp.';
    const retry = byId('quote-retry');
    retry.hidden = saved || Boolean(state.rejected);
    const wait = state.retryAfter - Date.now();
    const status = byId('quote-status');
    if (state.rejected === 409) {
      status.textContent = 'Ya existe otra consulta con ese identificador. Para enviar estos datos, hacé otra cotización.';
    } else if (state.rejected) {
      status.textContent = 'No pudimos validar los datos. Revisalos y hacé otra cotización, o consultá por WhatsApp.';
    } else if (wait > 0) {
      const minutes = Math.ceil(wait / 60000);
      status.textContent = 'Se alcanzó el límite de consultas. Esperá ' + minutes +
        (minutes === 1 ? ' minuto' : ' minutos') + ' para reintentar o escribile a Sonia por WhatsApp.';
      retry.disabled = true;
      setTimeout(() => {
        retry.disabled = false;
        status.textContent = 'Ya podés reintentar el envío de tu consulta.';
      }, wait);
    }
    retry.addEventListener('click', () => {
      if (sending || state.saved || state.rejected || retry.disabled) return;
      retry.disabled = true;
      byId('transferencia-reset-link').hidden = true;
      byId('quote-status').textContent = 'Estamos enviando tu consulta…';
      return submit(state.quote, true);
    });
    byId('transferencia-reset-link').addEventListener('click', event => {
      try { window.sessionStorage.removeItem(storageKey); } catch { /* Sin almacenamiento. */ }
      if (!formCard) return;
      event.preventDefault();
      current = null;
      root.hidden = true;
      root.replaceChildren();
      formCard.hidden = false;
      const form = byId('transferencia-form');
      form.reset();
      form.dispatchEvent(new Event('change'));
      byId('transferencia-title').textContent = defaultTitle;
      byId('transfer-price').focus();
    });
  }

  async function submit(quote, retry = false) {
    if (sending) return;
    sending = true;
    try {
      const previous = readSession() || current;
      // El origen se fija al primer intento, fuera del cálculo y de la comparación
      // que decide si hay que reutilizar el identificador de la consulta.
      const state = previous?.quote.requestId === quote.requestId
        ? previous
        : { quote: { ...quote, campaign: window.currentCampaign?.() }, saved: false };
      current = state;
      let stored = storeSession(state);
      if (!state.saved && !state.rejected && !(state.retryAfter > Date.now())) {
        const receipt = await saveQuote(state.quote);
        const last = readSession();
        const alreadyCounted = last?.quote.requestId === state.quote.requestId && last.saved;
        state.saved = Boolean(receipt.saved || alreadyCounted);
        state.rejected = receipt.rejected;
        state.retryAfter = receipt.retryAfter;
        stored = storeSession(state);
        if (state.saved && !alreadyCounted) trackReceipt(state.quote);
      }
      if (state.saved && stored && byId('transferencia-form')) {
        window.location.href = 'cotizacion-transferencia-resultado';
        return;
      }
      render(state);
      byId('quote-status').focus({ preventScroll: true });
      byId(retry ? 'quote-receipt' : 'transferencia-result').scrollIntoView({ block: 'start' });
    } finally {
      sending = false;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    current = readSession();
    if (!byId('transferencia-form') || (current && !current.saved)) render(current);
  });

  // Al volver desde el resultado, el navegador puede restaurar una copia de la
  // página justo en medio de un reintento. Mostrá el estado confirmado más reciente.
  window.addEventListener('pageshow', event => {
    if (!event.persisted || sending) return;
    current = readSession() || current;
    if (!byId('transferencia-form') || !byId('transferencia-result').hidden) render(current);
  });

  return { submit, previousQuote: () => current?.quote };
})();
