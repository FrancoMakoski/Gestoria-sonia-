'use strict';

const core = require('../js/transferencia-calculator-core');

const withoutBreakdown = {
  serviceFeeFormatted: null, registryAmountFormatted: null, stampedTotalFormatted: null,
  stampsFormatted: null, interestFormatted: null, penaltyFormatted: null, totalFormatted: null
};

// Las pestañas abiertas antes de la actualización solo mandaban la etiqueta.
function legacySellerKey(label) {
  const clean = String(label || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (/^(menos de|hasta) 90 dias$/.test(clean)) return 'lt90';
  if (clean === 'mas de 90 dias y hasta 1 ano') return '90d1y';
  if (clean === 'mas de 4 anos') return 'gt4';
  const years = clean.match(/^(?:entre|mas de) ([123]) anos? y (?:hasta )?([234]) anos$/);
  return years ? years[1] + 'y' + years[2] + 'y' : '';
}

function validDate(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(key) || key < '1900-01-01') return false;
  return core.formatDateKey(new Date(key + 'T00:00:00')) === key;
}

// Distintos navegadores pueden usar espacios no separables o agrupar de
// forma distinta los miles. El valor en centavos debe ser idéntico.
function cents(value) {
  const text = String(value).replace(/[\s$]/g, '');
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(text)) return NaN;
  return Math.round(Number(text.replaceAll('.', '').replace(',', '.')) * 100);
}

module.exports = function normalizeQuote(payload, { price, clientWhatsapp, includeBreakdown }, httpError,
  today = core.formatDateKey(core.todayInMisiones())) {
  const invalid = () => httpError(422, 'Revisá los datos y volvé a calcular la transferencia.', true);
  if (payload.quoteVersion !== undefined) {
    if (payload.quoteVersion !== 2 || !validDate(payload.calculationDate) ||
        payload.calculationDate > today || payload.price !== price) throw invalid();
    let quote;
    try {
      quote = core.calculateWebQuote({ ...payload, clientWhatsapp, price });
    } catch (error) {
      if (error instanceof core.TransferenciaCalculationError) throw invalid();
      throw error;
    }
    // Los datos originales se guardan por separado. Sólo el servidor fija el detalle.
    if (quote.includeBreakdown !== includeBreakdown || quote.includeBreakdown !== payload.includeBreakdown ||
        quote.misionesLabel !== payload.misionesLabel) throw invalid();
    for (const [field, expected] of Object.entries(quote)) {
      if (field.endsWith('Formatted') && cents(payload[field]) !== cents(expected)) throw invalid();
    }
    if (!quote.includeBreakdown && Object.keys(withoutBreakdown).some(k => payload[k] != null)) throw invalid();
    return quote.includeBreakdown ? quote : { ...withoutBreakdown, ...quote };
  }
  if (payload.sellerSignatureDate !== undefined || payload.registryMode !== undefined ||
      payload.misionesResident !== undefined) throw invalid();
  const legacy = payload.sellerAgeKey === undefined;
  const sellerAgeKey = legacy ? legacySellerKey(payload.ageLabel) : payload.sellerAgeKey;
  const typeLabel = payload.typeLabel || 'Vehículo';
  if (!['Auto', 'Moto', 'Vehículo'].includes(typeLabel)) throw invalid();
  const calculationDate = legacy ? today : payload.calculationDate;
  if (!validDate(calculationDate) || calculationDate > today) throw invalid();

  // Una consulta sin datos de firmas ni domicilio no tiene estimación.
  if (legacy && !includeBreakdown && !sellerAgeKey) {
    return {
      ...withoutBreakdown, clientWhatsapp, typeLabel, price, priceFormatted: '$ ' + price.toLocaleString('es-AR'),
      includeBreakdown: false, misionesLabel: '-', ageLabel: '-', buyerSignatureLabel: '-',
      disclaimer: 'Faltan datos para estimar la transferencia.'
    };
  }
  if (typeof sellerAgeKey !== 'string' || !Object.hasOwn(core.sellerLabels, sellerAgeKey)) throw invalid();
  const { buyerSignatureRange, buyerSignatureDate } = payload;
  if (!['lt15', 'gt15'].includes(buyerSignatureRange)) throw invalid();
  if (buyerSignatureRange === 'gt15') {
    if (!validDate(buyerSignatureDate) || buyerSignatureDate > calculationDate) throw invalid();
    if (!legacy && core.contarDiasHabiles(new Date(buyerSignatureDate + 'T00:00:00'),
      new Date(calculationDate + 'T00:00:00'), new Set()) <= 15) throw invalid();
  }
  const normalized = core.calculateWebQuote({
    clientWhatsapp, price, typeLabel, includeBreakdown, sellerAgeKey,
    buyerSignatureRange, buyerSignatureDate, calculationDate
  });
  // Las versiones anteriores redondeaban cada renglón a pesos enteros.
  // Siempre usamos el cálculo del servidor en la bandeja y en los avisos.
  if (!legacy) {
    if (payload.misionesLabel !== normalized.misionesLabel) throw invalid();
    for (const [field, expected] of Object.entries(normalized)) {
      if (field.endsWith('Formatted') && cents(payload[field]) !== cents(expected)) throw invalid();
    }
  }
  return includeBreakdown ? normalized : { ...withoutBreakdown, ...normalized };
};
