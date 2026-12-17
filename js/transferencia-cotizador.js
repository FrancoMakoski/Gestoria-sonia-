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
  const mode = byId('registry-mode');
  if (!calculator || !mode || !result) return;
  const registryValue = byId('registry-value');
  const acaraValue = byId('acara-value');
  const valuations = byId('transfer-valuations');
  const review = byId('transfer-review');
  const residence = form.elements.misionesResidence;
  const vehicle = form.elements.vehicleType;

  function parsePrice(field) {
    const raw = field.value.trim();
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
    byId('misiones-options').hidden = !local;
    mode.disabled = !local;
    let validAmounts = true;
    for (const field of [price, registryValue, acaraValue]) {
      field.disabled = field !== price && !local;
      const bad = !field.disabled && field.value !== '' && !parsePrice(field);
      if (bad) validAmounts = false;
      field.setCustomValidity(bad ? 'Ingresá pesos enteros, por ejemplo 15.000.000.' : '');
    }
    whatsapp.setCustomValidity(whatsapp.value && !validPhone()
      ? 'Ingresá 10 dígitos con código de área, sin 0 ni 15, o el número completo con + y código de país.' : '');

    const today = calculator.formatDateKey(calculator.todayInMisiones());
    const sellerSignatureDate = signatureValue('seller', today);
    const buyerSignatureDate = signatureValue('buyer', today);
    let quote;
    if (validAmounts && parsePrice(price) && sellerSignatureDate && buyerSignatureDate) {
      quote = calculator.calculateWebQuote({
        quoteVersion: 2,
        price: parsePrice(price),
        typeLabel: vehicle.value === 'moto' ? 'Moto' : 'Auto',
        misionesResident: local,
        registryMode: local ? mode.value : 'ordinary',
        registryValue: local && registryValue.value ? parsePrice(registryValue) : null,
        acaraValue: local && acaraValue.value ? parsePrice(acaraValue) : null,
        sellerSignatureDate, buyerSignatureDate, calculationDate: today,
        clientWhatsapp: whatsapp.value.trim()
      });
    }
    const manual = quote && !quote.includeBreakdown;
    review.hidden = !local || !manual;
    review.textContent = review.hidden ? '' : quote.disclaimer;
    submitButton.textContent = local && !manual ? 'Cotizar y enviar consulta' : 'Enviar consulta';
    return quote;
  }

  function signatureValue(party, today) {
    const key = party + '-signature';
    const selection = byId(key).value;
    const field = byId(key + '-date');
    const active = selection === 'signed';
    byId(key + '-date-group').hidden = !active;
    field.disabled = !active;
    field.required = active;
    field.setCustomValidity('');
    if (!active) return selection;
    field.max = today;
    if (!field.value) return '';
    const date = new Date(field.value + 'T00:00:00');
    if (Number.isNaN(date.getTime()) || calculator.formatDateKey(date) !== field.value ||
        field.value > today || date.getFullYear() < 1900) {
      field.setCustomValidity('Ingresá una fecha válida de firma, hasta el día de hoy.');
      return '';
    }
    return field.value;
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
    try {
      const quote = updateForm();
      if (!registryValue.disabled && [registryValue, acaraValue].some(f => f.validity?.customError)) {
        valuations.open = true;
      }
      if (!form.reportValidity() || !quote) return;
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
