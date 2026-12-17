document.addEventListener('DOMContentLoaded', () => {
  'use strict';
  const byId = id => document.getElementById(id);
  const form = byId('transferencia-form');
  if (!form) return;

  const result = window.TransferenciaResultado;
  const calculator = window.TransferenciaCalculatorCore;
  const submitButton = byId('transferencia-submit-btn');
  const status = byId('transferencia-form-status');
  const price = byId('transfer-price');
  const whatsapp = byId('client-whatsapp');
  const seller = byId('transfer-age');
  const buyer = byId('buyer-signature-range');
  const signature = byId('buyer-signature-date');
  const residence = form.elements.misionesResidence;
  const vehicle = form.elements.vehicleType;

  function parsePrice() {
    const raw = price.value.trim();
    if (!/^(?:\d{1,12}|\d{1,3}(?:\.\d{3}){1,3})$/.test(raw)) return 0;
    return Number(raw.replaceAll('.', ''));
  }

  function validPhone() {
    const raw = whatsapp.value.trim();
    if (!/^\+?[\d ()-]+$/.test(raw)) return false;
    const digits = raw.replace(/\D/g, '');
    if (raw.startsWith('+') && !digits.startsWith('54')) return /^[1-9]\d{9,14}$/.test(digits);
    if (/^549?[1-9]\d{9}$/.test(digits)) return true;
    return !raw.startsWith('+') && /^[09]?[1-9]\d{9}$/.test(digits);
  }

  function updateForm() {
    for (const input of form.querySelectorAll('input[type="radio"]')) {
      input.closest('.vehicle-type-option').classList.toggle('is-active', input.checked);
    }
    const local = residence.value === 'si';
    byId('other-province-note').hidden = local;
    submitButton.textContent = local ? 'Cotizar y enviar consulta' : 'Enviar consulta';
    price.setCustomValidity(price.value && !parsePrice()
      ? 'Ingresá el precio en pesos enteros, por ejemplo 15.000.000.' : '');
    whatsapp.setCustomValidity(whatsapp.value && !validPhone()
      ? 'Ingresá 10 dígitos con código de área, sin 0 ni 15, o el número completo con + y código de país.' : '');

    const needsDate = buyer.value === 'gt15';
    byId('buyer-signature-date-group').hidden = !needsDate;
    signature.disabled = !needsDate;
    signature.required = needsDate;
    signature.setCustomValidity('');
    if (!needsDate || !calculator) return;

    const today = calculator.todayInMisiones();
    signature.max = calculator.formatDateKey(today);
    const date = new Date(signature.value + 'T00:00:00');
    const help = byId('buyer-signature-date-help');
    help.textContent = 'Para estimar los días hábiles contamos de lunes a viernes, sin descontar feriados.';
    if (!signature.value) return;
    if (Number.isNaN(date.getTime()) || calculator.formatDateKey(date) !== signature.value ||
        date > today || date.getFullYear() < 1900) {
      signature.setCustomValidity('Ingresá una fecha válida de firma, hasta el día de hoy.');
      return;
    }
    const days = calculator.contarDiasHabiles(date, today, new Set());
    if (days <= 15) {
      signature.setCustomValidity('Revisá la fecha o elegí «Hasta 15 días hábiles».');
    }
    help.textContent = 'Pasaron ' + days + ' días hábiles aprox., sin descontar feriados.';
  }

  function buildQuote() {
    return calculator.calculateWebQuote({
      price: parsePrice(),
      typeLabel: vehicle.value === 'moto' ? 'Moto' : 'Auto',
      includeBreakdown: residence.value === 'si',
      sellerAgeKey: seller.value,
      buyerSignatureRange: buyer.value,
      buyerSignatureDate: signature.value,
      calculationDate: calculator.formatDateKey(calculator.todayInMisiones()),
      clientWhatsapp: whatsapp.value.trim()
    });
  }

  function newRequestId() {
    if (window.crypto.randomUUID) return window.crypto.randomUUID();
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    return hex.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
  }

  function setLoading(loading) {
    byId('transferencia-fields').disabled = loading;
    form.setAttribute('aria-busy', String(loading));
    if (loading) {
      submitButton.textContent = 'Enviando consulta…';
      status.textContent = 'Estamos esperando la confirmación de la gestoría.';
      status.classList.remove('is-error');
    } else {
      status.textContent = '';
      updateForm();
    }
  }

  form.addEventListener('input', updateForm);
  form.addEventListener('change', updateForm);
  window.addEventListener('pageshow', () => setLoading(false));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (byId('transferencia-fields').disabled) return;
    updateForm();
    if (!form.reportValidity()) return;
    try {
      const quote = buildQuote();
      const previous = result.previousQuote();
      const unchanged = previous && Object.keys(quote).every(key => previous[key] === quote[key]);
      quote.requestId = unchanged ? previous.requestId : newRequestId();
      setLoading(true);
      await result.submit(quote);
      setLoading(false);
    } catch {
      setLoading(false);
      status.classList.add('is-error');
      status.textContent = 'No pudimos completar la cotización. Recargá la página o consultá por WhatsApp.';
    }
  });
  updateForm();
  submitButton.disabled = false;
});
