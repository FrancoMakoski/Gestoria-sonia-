(function initTransferenciaCalculator(globalScope) {
  'use strict';

  const STAMP_RATE = 0.03;
  const MONTHLY_INTEREST_RATE = 0.0589;
  const AUTO_REGISTRATION_RATE = 0.01;
  // Margen de revisión en pesos por módulo para diciembre de 2026.
  // Cubre media UVA observada hasta el 17/12. Nunca se usa para cobrar.
  const MODULE_REVIEW_LIMIT = 1125;

  // Calendario observado en el simulador de ATM Misiones. No es el calendario
  // del Registro. En 2026 la simulación provincial no descontó feriados.
  const atmHolidays = new Set([
    '2024-01-01', '2024-02-12', '2024-02-13', '2024-03-28', '2024-03-29',
    '2024-04-01', '2024-04-02', '2024-05-01', '2024-06-17', '2024-06-20',
    '2024-06-21', '2024-07-09', '2024-10-11', '2024-11-18', '2024-12-25',
    '2025-01-01', '2025-03-03', '2025-03-04', '2025-03-24', '2025-04-02',
    '2025-04-17', '2025-04-18', '2025-05-01', '2025-05-02', '2025-06-16',
    '2025-06-20', '2025-07-09', '2025-08-15', '2025-11-21', '2025-11-24',
    '2025-12-08', '2025-12-25'
  ]);
  // Referencia administrativa nacional. No incluye cierres particulares
  // de una seccional. Agregar cada año al publicarse el calendario.
  const registryHolidays = new Set([...atmHolidays,
    '2024-06-27', '2024-12-24', '2024-12-31',
    '2025-06-27', '2025-10-10', '2025-12-24', '2025-12-31',
    '2026-01-01', '2026-02-16', '2026-02-17', '2026-03-23', '2026-03-24',
    '2026-04-02', '2026-04-03', '2026-05-01', '2026-05-25', '2026-06-15',
    '2026-07-09', '2026-07-10', '2026-08-17', '2026-10-12', '2026-11-23',
    '2026-12-07', '2026-12-08', '2026-12-25',
    '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-24', '2027-03-25',
    '2027-03-26', '2027-04-02', '2027-05-25', '2027-06-21', '2027-07-09',
    '2027-08-16', '2027-10-11', '2027-12-08'
  ]);

  const BUYER_RESIDENCE_IGNORED_WARNING =
    'titularNuevoTieneDomicilioEnMisiones no afecta el calculo matematico actual.';
  const HOLIDAYS_ESTIMATE_WARNING =
    'No se informo un calendario de feriados. Los dias habiles se calculan solo excluyendo sabados y domingos.';
  const ACARA_ESTIMATE_WARNING =
    'No se informo valorACARA. La base se calculo solo con precioCompra y el resultado queda estimado.';
  const MOTORCYCLE_MODEL_BASE_WARNING =
    'Se uso fechaModeloBase para antiguedad de moto. Es un fallback estimado; funcionalmente conviene fechaPrimeraInscripcion.';
  const MOTO_REFERENCE_DATE_WARNING =
    'La referencia para antiguedad de moto se tomo sobre fechaLiquidacion. Si operativamente corresponde otra fecha, hay que configurarla.';
  const MULTA_BOUNDARY_WARNING =
    'La multa usa esta interpretacion: primer tramo por hasta 15 dias habiles de mora; tramos siguientes por ventanas de meses calendario contadas desde el inicio de la mora.';

  class TransferenciaCalculationError extends Error {
    constructor(code, message, details) {
      super(message);
      this.name = 'TransferenciaCalculationError';
      this.code = code;
      this.details = details || null;
    }
  }

  function calculateTransferencia(input, options = {}) {
    const warnings = [];
    const normalized = normalizeInput(input);
    const holidaySet = buildHolidaySet(options.holidays || []);

    if (!options.holidays || options.holidays.length === 0) {
      warnings.push(HOLIDAYS_ESTIMATE_WARNING);
    }

    if (normalized.titularNuevoTieneDomicilioEnMisiones !== undefined) {
      warnings.push(BUYER_RESIDENCE_IGNORED_WARNING);
    }

    const fechaInstrumentoEfectiva = resolveFechaInstrumentoEfectiva(
      normalized.fechaFirmaVendedor,
      normalized.fechaFirmaComprador
    );

    const fechaLiquidacion = normalized.fechaLiquidacion || todayDateOnly();

    if (compareDates(fechaLiquidacion, fechaInstrumentoEfectiva) < 0) {
      throw new TransferenciaCalculationError(
        'INVALID_LIQUIDATION_DATE',
        'fechaLiquidacion no puede ser anterior a la fechaInstrumentoEfectiva.',
        {
          fechaLiquidacion: formatDateKey(fechaLiquidacion),
          fechaInstrumentoEfectiva: formatDateKey(fechaInstrumentoEfectiva)
        }
      );
    }

    const fechaVencimiento = addBusinessDays(fechaInstrumentoEfectiva, 15, holidaySet);

    const stampBaseInfo = resolveTaxBase({
      precioCompra: normalized.precioCompra,
      valorACARA: normalized.valorACARA
    });

    if (stampBaseInfo.estimated) {
      warnings.push(ACARA_ESTIMATE_WARNING);
    }

    const liquidacionSellos = round2(stampBaseInfo.base * STAMP_RATE);
    const interes = calculateInteres({
      liquidacionSellos,
      fechaVencimiento,
      fechaLiquidacion
    });

    const multaInfo = calculateMulta({
      liquidacionSellos,
      fechaVencimiento,
      fechaLiquidacion,
      holidaySet
    });

    warnings.push(MULTA_BOUNDARY_WARNING);

    const registrationInfo = resolveRegistroInfo({
      input: normalized,
      fechaInstrumentoEfectiva,
      fechaLiquidacion,
      defaultBaseStrategy: options.registrationBaseStrategy || 'max_price_vs_acara',
      motoAgeReferenceDateStrategy: options.motoAgeReferenceDateStrategy || 'fechaLiquidacion'
    });

    warnings.push(...registrationInfo.warnings);

    const tasa = 0;
    const totalAPagar = round2(
      liquidacionSellos +
      tasa +
      interes +
      multaInfo.multa +
      registrationInfo.precioRegistro
    );

    const estimated =
      stampBaseInfo.estimated ||
      registrationInfo.estimated ||
      (!options.holidays || options.holidays.length === 0);

    return {
      fechaInstrumentoEfectiva,
      fechaVencimiento,
      fechaLiquidacion,
      baseImponible: stampBaseInfo.base,
      liquidacionSellos,
      tasa,
      interes,
      multa: multaInfo.multa,
      baseRegistro: registrationInfo.baseRegistro,
      tasaRegistro: registrationInfo.tasaRegistro,
      precioRegistro: registrationInfo.precioRegistro,
      totalAPagar,
      detalle: {
        diasHabilesMora: multaInfo.diasHabilesMora,
        fechaInicioMora: multaInfo.fechaInicioMora,
        moto: registrationInfo.moto || null,
        baseImponibleEstimado: stampBaseInfo.estimated,
        baseRegistroEstimado: registrationInfo.estimated
      },
      meta: {
        estimated,
        warnings: uniqueStrings(warnings),
        sources: {
          valorFiscal: normalized.valorACARA != null ? 'valorACARA' : 'precioCompra',
          baseRegistroStrategy: registrationInfo.baseStrategy,
          motoAgeSource: registrationInfo.moto ? registrationInfo.moto.ageSource : null
        }
      }
    };
  }

  function normalizeInput(raw) {
    if (!raw || typeof raw !== 'object') {
      throw new TransferenciaCalculationError(
        'INVALID_INPUT',
        'El input de la calculadora debe ser un objeto.'
      );
    }

    const tipoVehiculo = raw.tipoVehiculo;
    if (tipoVehiculo !== 'auto' && tipoVehiculo !== 'moto') {
      throw new TransferenciaCalculationError(
        'INVALID_VEHICLE_TYPE',
        'tipoVehiculo debe ser "auto" o "moto".'
      );
    }

    const precioCompra = assertPositiveNumber(raw.precioCompra, 'precioCompra');
    const valorACARA = raw.valorACARA == null ? null : assertPositiveNumber(raw.valorACARA, 'valorACARA');

    return {
      tipoVehiculo,
      titularNuevoTieneDomicilioEnMisiones: raw.titularNuevoTieneDomicilioEnMisiones,
      precioCompra,
      valorACARA,
      fechaFirmaVendedor: coerceOptionalDate(raw.fechaFirmaVendedor, 'fechaFirmaVendedor'),
      fechaFirmaComprador: coerceOptionalDate(raw.fechaFirmaComprador, 'fechaFirmaComprador'),
      antiguedadFirmaVendedor: raw.antiguedadFirmaVendedor || null,
      antiguedadFirmaComprador: raw.antiguedadFirmaComprador || null,
      fechaLiquidacion: raw.fechaLiquidacion ? coerceOptionalDate(raw.fechaLiquidacion, 'fechaLiquidacion') : null,
      fechaPrimeraInscripcion: coerceOptionalDate(raw.fechaPrimeraInscripcion, 'fechaPrimeraInscripcion'),
      fechaPatentamiento: coerceOptionalDate(raw.fechaPatentamiento, 'fechaPatentamiento'),
      fechaModeloBase: coerceOptionalDate(raw.fechaModeloBase, 'fechaModeloBase'),
      antiguedadVehiculoExacta: raw.antiguedadVehiculoExacta == null
        ? null
        : assertNonNegativeNumber(raw.antiguedadVehiculoExacta, 'antiguedadVehiculoExacta')
    };
  }

  function resolveFechaInstrumentoEfectiva(fechaFirmaVendedor, fechaFirmaComprador) {
    if (!fechaFirmaVendedor || !fechaFirmaComprador) {
      throw new TransferenciaCalculationError(
        'MISSING_SIGNATURE_DATES',
        'Para calcular fechaInstrumentoEfectiva, fechaVencimiento, interes y multa necesitas las dos fechas exactas: fechaFirmaVendedor y fechaFirmaComprador.'
      );
    }

    return maxDate([fechaFirmaVendedor, fechaFirmaComprador]);
  }

  function resolveTaxBase({ precioCompra, valorACARA }) {
    if (valorACARA == null) {
      return {
        base: precioCompra,
        estimated: true
      };
    }

    return {
      base: Math.max(precioCompra, valorACARA),
      estimated: false
    };
  }

  function resolveRegistroInfo({
    input,
    fechaInstrumentoEfectiva,
    fechaLiquidacion,
    defaultBaseStrategy,
    motoAgeReferenceDateStrategy
  }) {
    const warnings = [];
    const supportedStrategies = new Set(['max_price_vs_acara', 'dnrpa_priority', 'price_only']);
    const baseStrategy = supportedStrategies.has(defaultBaseStrategy)
      ? defaultBaseStrategy
      : 'dnrpa_priority';

    const baseRegistroInfo = resolveRegistrationBase({
      precioCompra: input.precioCompra,
      valorACARA: input.valorACARA,
      strategy: baseStrategy
    });

    if (baseRegistroInfo.estimated) {
      warnings.push(ACARA_ESTIMATE_WARNING);
    }

    if (input.tipoVehiculo === 'auto') {
      return {
        baseRegistro: baseRegistroInfo.base,
        baseStrategy,
        tasaRegistro: AUTO_REGISTRATION_RATE,
        precioRegistro: round2(baseRegistroInfo.base * AUTO_REGISTRATION_RATE),
        estimated: baseRegistroInfo.estimated,
        warnings
      };
    }

    const motoAgeInfo = resolveMotoAgeInfo({
      input,
      fechaLiquidacion,
      fechaInstrumentoEfectiva,
      referenceDateStrategy: motoAgeReferenceDateStrategy
    });

    warnings.push(...motoAgeInfo.warnings);

    const precioRegistro = round2(baseRegistroInfo.base * motoAgeInfo.tasaRegistro);

    return {
      baseRegistro: baseRegistroInfo.base,
      baseStrategy,
      tasaRegistro: motoAgeInfo.tasaRegistro,
      precioRegistro,
      estimated: baseRegistroInfo.estimated || motoAgeInfo.estimated,
      warnings,
      moto: {
        ageSource: motoAgeInfo.ageSource,
        ageReferenceDate: motoAgeInfo.referenceDate,
        antiguedadDias: motoAgeInfo.antiguedadDias
      }
    };
  }

  function resolveRegistrationBase({ precioCompra, valorACARA, strategy }) {
    if (strategy === 'price_only') {
      return {
        base: precioCompra,
        estimated: valorACARA == null
      };
    }

    if (strategy === 'dnrpa_priority') {
      return {
        base: valorACARA == null ? precioCompra : valorACARA,
        estimated: valorACARA == null
      };
    }

    if (valorACARA == null) {
      return {
        base: precioCompra,
        estimated: true
      };
    }

    return {
      base: Math.max(precioCompra, valorACARA),
      estimated: false
    };
  }

  function resolveMotoAgeInfo({ input, fechaLiquidacion, fechaInstrumentoEfectiva, referenceDateStrategy }) {
    const warnings = [];
    const referenceDate = referenceDateStrategy === 'fechaInstrumentoEfectiva'
      ? fechaInstrumentoEfectiva
      : fechaLiquidacion;

    if (referenceDateStrategy !== 'fechaInstrumentoEfectiva' && referenceDateStrategy !== 'fechaLiquidacion') {
      throw new TransferenciaCalculationError(
        'INVALID_MOTO_REFERENCE_DATE_STRATEGY',
        'motoAgeReferenceDateStrategy debe ser "fechaLiquidacion" o "fechaInstrumentoEfectiva".'
      );
    }

    if (referenceDateStrategy === 'fechaLiquidacion') {
      warnings.push(MOTO_REFERENCE_DATE_WARNING);
    }

    if (input.antiguedadVehiculoExacta != null) {
      return {
        tasaRegistro: resolveMotoRateFromYears(input.antiguedadVehiculoExacta),
        ageSource: 'antiguedadVehiculoExacta',
        antiguedadDias: null,
        referenceDate,
        estimated: false,
        warnings
      };
    }

    const source = resolveMotoAgeSource(input);
    const antiguedadDias = differenceInCalendarDays(source.date, referenceDate);

    if (source.kind === 'fechaModeloBase') {
      warnings.push(MOTORCYCLE_MODEL_BASE_WARNING);
    }

    return {
      tasaRegistro: resolveMotoRateFromDateDiff(source.date, referenceDate),
      ageSource: source.kind,
      antiguedadDias,
      referenceDate,
      estimated: source.kind === 'fechaModeloBase',
      warnings
    };
  }

  function resolveMotoAgeSource(input) {
    if (input.fechaPrimeraInscripcion) {
      return {
        kind: 'fechaPrimeraInscripcion',
        date: input.fechaPrimeraInscripcion
      };
    }

    if (input.fechaPatentamiento) {
      return {
        kind: 'fechaPatentamiento',
        date: input.fechaPatentamiento
      };
    }

    if (input.fechaModeloBase) {
      return {
        kind: 'fechaModeloBase',
        date: input.fechaModeloBase
      };
    }

    throw new TransferenciaCalculationError(
      'MISSING_MOTORCYCLE_AGE_SOURCE',
      'Para motos falta fechaPrimeraInscripcion o, en su defecto, fechaPatentamiento. fechaModeloBase solo deberia usarse como fallback estimado.'
    );
  }

  function resolveMotoRateFromYears(antiguedadVehiculoExacta) {
    if (antiguedadVehiculoExacta <= (90 / 365)) return 0.01;
    if (antiguedadVehiculoExacta <= 1) return 0.012;
    if (antiguedadVehiculoExacta <= 2) return 0.014;
    if (antiguedadVehiculoExacta <= 3) return 0.016;
    if (antiguedadVehiculoExacta <= 4) return 0.018;
    return 0.02;
  }

  function resolveMotoRateFromDateDiff(fechaBase, fechaReferencia) {
    const ageDays = differenceInCalendarDays(fechaBase, fechaReferencia);
    if (ageDays <= 90) return 0.01;
    if (compareDates(fechaReferencia, addYearsClamped(fechaBase, 1)) <= 0) return 0.012;
    if (compareDates(fechaReferencia, addYearsClamped(fechaBase, 2)) <= 0) return 0.014;
    if (compareDates(fechaReferencia, addYearsClamped(fechaBase, 3)) <= 0) return 0.016;
    if (compareDates(fechaReferencia, addYearsClamped(fechaBase, 4)) <= 0) return 0.018;
    return 0.02;
  }

  function calculateRegistrationRate(params) {
    if (!params || typeof params !== 'object') {
      throw new TransferenciaCalculationError(
        'INVALID_INPUT',
        'calcularTasaRegistro requiere un objeto de parametros.'
      );
    }

    if (params.tipoVehiculo === 'auto') {
      return AUTO_REGISTRATION_RATE;
    }

    if (params.tipoVehiculo !== 'moto') {
      throw new TransferenciaCalculationError(
        'INVALID_VEHICLE_TYPE',
        'tipoVehiculo debe ser "auto" o "moto".'
      );
    }

    if (params.antiguedadMotoExacta != null) {
      return resolveMotoRateFromYears(assertNonNegativeNumber(params.antiguedadMotoExacta, 'antiguedadMotoExacta'));
    }

    const fechaBase = coerceOptionalDate(
      params.fechaPrimeraInscripcionMoto || params.fechaPrimeraInscripcion || params.fechaPatentamiento || params.fechaModeloBase,
      'fechaPrimeraInscripcionMoto'
    );
    const fechaReferencia = coerceOptionalDate(
      params.fechaReferencia || params.fechaLiquidacion || params.fechaInstrumentoEfectiva,
      'fechaReferencia'
    );

    if (!fechaBase || !fechaReferencia) {
      throw new TransferenciaCalculationError(
        'MISSING_MOTORCYCLE_AGE_SOURCE',
        'Para calcular la tasa de moto necesitas antiguedadMotoExacta o una fecha base y una fecha de referencia.'
      );
    }

    return resolveMotoRateFromDateDiff(fechaBase, fechaReferencia);
  }

  function calculateInteres({ liquidacionSellos, fechaVencimiento, fechaLiquidacion }) {
    if (compareDates(fechaLiquidacion, fechaVencimiento) <= 0) {
      return 0;
    }

    let cursor = addCalendarDays(fechaVencimiento, 1);
    let factor = 0;

    // Los índices de ATM cambian de régimen al 19/09/24 (ratificación
    // de la RG 9/24). La publicación fue el 23. Se replica el simulador.
    const change = new Date(2024, 8, 19);
    if (cursor < change) {
      const endExclusive = minDate(change, addCalendarDays(fechaLiquidacion, 1));
      factor = differenceInCalendarDays(cursor, endExclusive) * 0.09 * 12 / 365;
      cursor = endExclusive;
    }

    while (compareDates(cursor, fechaLiquidacion) <= 0) {
      const currentMonthEnd = endOfMonth(cursor);
      const segmentEnd = minDate(currentMonthEnd, fechaLiquidacion);
      const diasMoraDelMes = differenceInCalendarDays(cursor, segmentEnd) + 1;
      const diasTotalesDelMes = daysInMonth(cursor);

      factor += MONTHLY_INTEREST_RATE * diasMoraDelMes / diasTotalesDelMes;
      cursor = addCalendarDays(segmentEnd, 1);
    }

    return round2(liquidacionSellos * factor);
  }

  function calculateMulta({ liquidacionSellos, fechaVencimiento, fechaLiquidacion, holidaySet }) {
    if (compareDates(fechaLiquidacion, fechaVencimiento) <= 0) {
      return {
        multa: 0,
        diasHabilesMora: 0,
        fechaInicioMora: null
      };
    }

    const fechaInicioMora = addCalendarDays(fechaVencimiento, 1);
    const diasHabilesMora = countBusinessDaysBetween(fechaVencimiento, fechaLiquidacion, holidaySet);
    let factor = 0;

    if (diasHabilesMora <= 15) {
      factor = 0.1;
    } else if (compareDates(fechaLiquidacion, inclusiveMonthWindowEnd(fechaInicioMora, 3)) <= 0) {
      factor = 0.5;
    } else if (compareDates(fechaLiquidacion, inclusiveMonthWindowEnd(fechaInicioMora, 6)) <= 0) {
      factor = 1.0;
    } else if (compareDates(fechaLiquidacion, inclusiveMonthWindowEnd(fechaInicioMora, 9)) <= 0) {
      factor = 1.5;
    } else if (compareDates(fechaLiquidacion, inclusiveMonthWindowEnd(fechaInicioMora, 12)) <= 0) {
      factor = 2.0;
    } else {
      factor = 2.5;
    }

    return {
      multa: round2(liquidacionSellos * factor),
      diasHabilesMora,
      fechaInicioMora
    };
  }

  function inclusiveMonthWindowEnd(startDate, months) {
    const anniversary = addMonthsClamped(startDate, months);
    if (anniversary.getDate() === startDate.getDate()) {
      return addCalendarDays(anniversary, -1);
    }
    return anniversary;
  }

  function addBusinessDays(startDate, businessDaysToAdd, holidaySet) {
    let remaining = businessDaysToAdd;
    const cursor = cloneDate(startDate);

    while (remaining > 0) {
      cursor.setDate(cursor.getDate() + 1);
      if (isBusinessDay(cursor, holidaySet)) {
        remaining -= 1;
      }
    }

    return stripTime(cursor);
  }

  function countBusinessDaysBetween(startExclusive, endInclusive, holidaySet) {
    if (compareDates(endInclusive, startExclusive) <= 0) {
      return 0;
    }

    let count = 0;
    const cursor = cloneDate(startExclusive);

    while (compareDates(cursor, endInclusive) < 0) {
      cursor.setDate(cursor.getDate() + 1);
      if (isBusinessDay(cursor, holidaySet)) {
        count += 1;
      }
    }

    return count;
  }

  function buildHolidaySet(holidays) {
    return new Set((holidays || []).map(date => formatDateKey(coerceOptionalDate(date, 'holiday'))));
  }

  function isBusinessDay(date, holidaySet) {
    const day = date.getDay();
    if (day === 0 || day === 6) {
      return false;
    }
    return !holidaySet.has(formatDateKey(date));
  }

  function assertPositiveNumber(value, fieldName) {
    const numberValue = Number(value);
    if (!Number.isFinite(numberValue) || numberValue <= 0) {
      throw new TransferenciaCalculationError(
        'INVALID_NUMBER',
        `${fieldName} debe ser un numero mayor a 0.`,
        {
          fieldName,
          value
        }
      );
    }
    return numberValue;
  }

  function assertNonNegativeNumber(value, fieldName) {
    const numberValue = Number(value);
    if (!Number.isFinite(numberValue) || numberValue < 0) {
      throw new TransferenciaCalculationError(
        'INVALID_NUMBER',
        `${fieldName} debe ser un numero mayor o igual a 0.`,
        {
          fieldName,
          value
        }
      );
    }
    return numberValue;
  }

  function coerceOptionalDate(value, fieldName) {
    if (value == null || value === '') return null;

    let date;

    if (value instanceof Date) {
      date = new Date(value.getTime());
    } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const [year, month, day] = value.split('-').map(Number);
      date = new Date(year, month - 1, day);
    } else {
      date = new Date(value);
    }

    if (Number.isNaN(date.getTime())) {
      throw new TransferenciaCalculationError(
        'INVALID_DATE',
        `${fieldName} no es una fecha valida.`,
        {
          fieldName,
          value
        }
      );
    }

    return stripTime(date);
  }

  function stripTime(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function todayDateOnly() {
    return stripTime(new Date());
  }

  function cloneDate(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function compareDates(a, b) {
    return stripTime(a).getTime() - stripTime(b).getTime();
  }

  function maxDate(dates) {
    return dates.reduce((latest, current) => (compareDates(current, latest) > 0 ? current : latest));
  }

  function minDate(a, b) {
    return compareDates(a, b) <= 0 ? a : b;
  }

  function addCalendarDays(date, days) {
    const result = cloneDate(date);
    result.setDate(result.getDate() + days);
    return stripTime(result);
  }

  function addMonthsClamped(date, months) {
    const originalDay = date.getDate();
    const targetYear = date.getFullYear();
    const targetMonthIndex = date.getMonth() + months;
    const year = targetYear + Math.floor(targetMonthIndex / 12);
    const month = ((targetMonthIndex % 12) + 12) % 12;
    const lastDay = new Date(year, month + 1, 0).getDate();
    const day = Math.min(originalDay, lastDay);
    return new Date(year, month, day);
  }

  function addYearsClamped(date, years) {
    return addMonthsClamped(date, years * 12);
  }

  function endOfMonth(date) {
    return new Date(date.getFullYear(), date.getMonth() + 1, 0);
  }

  function daysInMonth(date) {
    return endOfMonth(date).getDate();
  }

  function differenceInCalendarDays(startDate, endDate) {
    const utcStart = Date.UTC(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
    const utcEnd = Date.UTC(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    return Math.floor((utcEnd - utcStart) / 86400000);
  }

  function formatDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function uniqueStrings(values) {
    return Array.from(new Set(values.filter(Boolean)));
  }

  // Honorarios de la gestoría. Las tasas por rango quedan solo para formularios antiguos.
  const fixedServiceFee = 150000;
  const registryRates = { lt90: 0.01, '90d1y': 0.012, '1y2y': 0.014, '2y3y': 0.016, '3y4y': 0.018, gt4: 0.02 };

  const amount = new Intl.NumberFormat('es-AR', {
    style: 'currency', currency: 'ARS', minimumFractionDigits: 0, maximumFractionDigits: 2
  });
  const calendar = new Intl.DateTimeFormat('es-AR', {
    day: '2-digit', month: '2-digit', year: 'numeric'
  });

  function todayInMisiones() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Argentina/Cordoba', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const date = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
    return new Date(date.year, date.month - 1, date.day);
  }

  function percent(rate) {
    return (rate * 100).toLocaleString('es-AR', { maximumFractionDigits: 2 }) + ' %';
  }

  // Los porcentajes configurados tienen hasta un decimal (p. ej., 1,2 %).
  function centsForRate(pesos, rate) {
    const perThousand = Math.round(rate * 1000);
    return Math.round(pesos * perThousand / 10);
  }

  const sellerLabels = {
    lt90: 'Hasta 90 días', '90d1y': 'Más de 90 días y hasta 1 año',
    '1y2y': 'Más de 1 año y hasta 2 años', '2y3y': 'Más de 2 años y hasta 3 años',
    '3y4y': 'Más de 3 años y hasta 4 años', gt4: 'Más de 4 años'
  };

  // Compatibilidad con las pestañas ya abiertas que sólo enviaban tramos.
  function calculateLegacyQuote({ price: purchase, typeLabel, includeBreakdown: local, sellerAgeKey,
    buyerSignatureRange, buyerSignatureDate, calculationDate, clientWhatsapp }) {
    const signatureDate = buyerSignatureRange === 'gt15' ? buyerSignatureDate : '';
    const signed = signatureDate ? new Date(signatureDate + 'T00:00:00') : null;
    const quote = {
      typeLabel,
      sellerAgeKey,
      calculationDate,
      misionesLabel: local ? 'Sí' : 'Otra provincia',
      price: purchase,
      priceFormatted: amount.format(purchase),
      clientWhatsapp,
      ageLabel: sellerLabels[sellerAgeKey],
      buyerSignatureRange,
      buyerSignatureDate: signatureDate,
      buyerSignatureLabel: signed ? calendar.format(signed) : 'Hasta 15 días hábiles',
      includeBreakdown: local,
      disclaimer: 'Para otra provincia necesitamos revisar la documentación antes de estimar el costo.'
    };
    if (!local) return quote;

    // En centavos para que cada importe visible sume exactamente al total.
    const registryRate = registryRates[sellerAgeKey];
    const registry = centsForRate(purchase, registryRate);
    const stamps = centsForRate(purchase, STAMP_RATE);
    let interest = 0;
    let penalty = 0;
    let note = 'Sellos estimados al ' + percent(STAMP_RATE) + ' del precio informado.';
    if (signed) {
      const today = new Date(calculationDate + 'T00:00:00');
      const holidays = atmHolidays;
      const due = addBusinessDays(signed, 15, holidays);
      const params = {
        liquidacionSellos: stamps / 100, fechaVencimiento: due, fechaLiquidacion: today, holidaySet: holidays
      };
      interest = Math.round(calculateInteres(params) * 100);
      penalty = Math.round(calculateMulta(params).multa * 100);
      note += ' Estimamos la mora al ' + calendar.format(today) +
        ' desde la firma del comprador, con vencimiento el ' + calendar.format(due) +
        '. Se usan tasas por período y el calendario estimado de ATM, que puede omitir feriados.';
    } else {
      note += ' Sin mora informada.';
    }
    const stampedTotal = stamps + interest + penalty;
    return {
      ...quote,
      disclaimer: 'Estimación en pesos argentinos sobre el precio informado. El importe final depende de la documentación.',
      registryRateLabel: percent(registryRate),
      serviceFeeFormatted: amount.format(fixedServiceFee),
      registryAmountFormatted: amount.format(registry / 100),
      stampedTotalFormatted: amount.format(stampedTotal / 100),
      stampsFormatted: amount.format(stamps / 100),
      interestFormatted: amount.format(interest / 100),
      penaltyFormatted: amount.format(penalty / 100),
      totalFormatted: amount.format((fixedServiceFee * 100 + registry + stampedTotal) / 100),
      registryNote: 'Usamos el ' + percent(registryRate) + ' por la antigüedad de la firma del vendedor.',
      selladoNote: note
    };
  }

  function parseDay(key) {
    if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key) || key < '1900-01-01') {
      throw new TransferenciaCalculationError('INVALID_DATE', 'Fecha inválida.');
    }
    const date = new Date(key + 'T00:00:00');
    if (formatDateKey(date) !== key) throw new TransferenciaCalculationError('INVALID_DATE', 'Fecha inválida.');
    return date;
  }

  function signatureInfo(key, today) {
    if (key === 'pending') return { date: null, label: 'Sin certificar' };
    if (key === 'unknown') return { date: null, label: 'Fecha a confirmar' };
    const date = parseDay(key);
    if (date > today) throw new TransferenciaCalculationError('INVALID_DATE', 'La firma no puede ser futura.');
    return { date, label: calendar.format(date) };
  }

  // Digesto I.I.1 art. 9 y Res. 586/2026, anexo I o II, arancel 7 B.
  function registryPeriods(due, today) {
    let periods = 0;
    while (periods < 5 && today > addYearsClamped(due, periods)) periods++;
    return periods;
  }

  function calculateWebQuote(input) {
    if (input.quoteVersion === undefined) return calculateLegacyQuote(input);
    const { quoteVersion, price, typeLabel, misionesResident, registryMode, registryValue, acaraValue,
      sellerSignatureDate, buyerSignatureDate, calculationDate, clientWhatsapp } = input;
    const validMoney = n => Number.isSafeInteger(n) && n > 0 && n <= 999999999999;
    if (quoteVersion !== 2 || !validMoney(price) || !['Auto', 'Moto'].includes(typeLabel) ||
        typeof misionesResident !== 'boolean' || !['ordinary', 'runa', 'special'].includes(registryMode) ||
        ![registryValue, acaraValue].every(n => n === null || validMoney(n))) {
      throw new TransferenciaCalculationError('INVALID_INPUT', 'Revisá importes, modalidad y vehículo.');
    }
    const today = parseDay(calculationDate);
    const seller = signatureInfo(sellerSignatureDate, today);
    const buyer = signatureInfo(buyerSignatureDate, today);
    const quote = {
      quoteVersion, typeLabel, calculationDate, price, clientWhatsapp, misionesResident, registryMode,
      registryValue, acaraValue, sellerSignatureDate, buyerSignatureDate,
      priceFormatted: amount.format(price), misionesLabel: misionesResident ? 'Sí' : 'Otra provincia',
      ageLabel: seller.label, buyerSignatureLabel: buyer.label
    };
    const review = disclaimer => ({ ...quote, includeBreakdown: false, disclaimer });
    if (!misionesResident) return review('Para otra provincia necesitamos revisar la documentación antes de estimar el costo.');
    if (registryMode === 'special') return review('El Registro aplica condiciones especiales a esta operación. Sonia revisará el caso.');
    if ([sellerSignatureDate, buyerSignatureDate].includes('unknown')) {
      return review('Para estimar la mora necesitamos confirmar la fecha de cada firma certificada.');
    }
    const dates = [seller.date, buyer.date].filter(Boolean).sort((a, b) => a - b);
    const [first, last] = dates;
    if (calculationDate < '2026-12-02' || (first && first.getFullYear() < 2024)) {
      return review('Hay fechas fuera del período verificado. Sonia revisará los aranceles y la mora antes de cotizar.');
    }
    const remote = registryMode === 'runa';
    const registryRate = remote ? 0.008 : 0.01;
    const registryBase = Math.max(price, registryValue || 0);
    const stampBase = Math.max(price, acaraValue || 0);
    const modules = typeLabel === 'Auto' ? (remote ? 26 : 32) : (remote ? 12 : 15);
    const principal = centsForRate(registryBase, registryRate);
    // Umbral prudencial de revisión, nunca un importe cobrado al cliente.
    // La tarifa mínima debe confirmarse en el Registro al cambiar el MRPA.
    if (principal <= modules * MODULE_REVIEW_LIMIT * 100) {
      return review('Puede aplicar el mínimo de ' + modules + ' módulos registrales. Sonia verificará el importe vigente antes de cotizar.');
    }
    const registryDue = first && addBusinessDays(first, 90, registryHolidays);
    const periods = registryDue ? registryPeriods(registryDue, today) : 0;
    const surcharge = Math.round(principal * periods / 5);
    const registry = principal + surcharge;
    const stamps = centsForRate(stampBase, STAMP_RATE);
    let interest = 0;
    let penalty = 0;
    let stampDue = null;
    let stampNote = 'Sellos al 3 % sobre ' + amount.format(stampBase) +
      (acaraValue ? ' según precio y valor ACARA.' : '. Falta comparar con ACARA.');
    if (last) {
      // Manual ATM, RG 35/2010, apartado 9. La firma de un cónyuge no interviene.
      stampDue = addBusinessDays(last, 15, atmHolidays);
      // En las simulaciones del 17/12/26 ATM adelantó algunos saltos de
      // multa respecto del tramo calendario. Evitar cotizar esos dos días.
      const start = addCalendarDays(stampDue, 1);
      if (today >= start && [3, 6, 9, 12].some(months => {
        const end = inclusiveMonthWindowEnd(start, months);
        const remaining = differenceInCalendarDays(today, end);
        return remaining === 0 || remaining === 1;
      })) {
        return review('La multa de sellos está por cambiar de tramo. Sonia confirmará el importe con ATM antes de cotizar.');
      }
      const params = { liquidacionSellos: stamps / 100, fechaVencimiento: stampDue,
        fechaLiquidacion: today, holidaySet: atmHolidays };
      interest = Math.round(calculateInteres(params) * 100);
      penalty = Math.round(calculateMulta(params).multa * 100);
      stampNote += ' Última firma el ' + calendar.format(last) + '. Vencimiento estimado el ' +
        calendar.format(stampDue) + '. El calendario del simulador de ATM puede omitir feriados.';
      if (interest) stampNote += ' Intereses por período hasta el ' + calendar.format(today) + '.';
    } else {
      stampNote += ' Sin mora de sellos porque aún faltan firmas.';
    }
    let registryNote = (remote ? 'RUNA remoto, sujeto a admisión' : 'Transferencia ordinaria') +
      ' al ' + percent(registryRate) + ' sobre ' + amount.format(registryBase) + '.' +
      (registryValue ? '' : ' Falta comparar con la tabla de la DNRPA.');
    if (first) {
      registryNote += ' Primera firma el ' + calendar.format(first) + '. Plazo estimado de 90 días hábiles hasta el ' +
        calendar.format(registryDue) + '.';
      if (periods) registryNote += ' Incluye ' + amount.format(surcharge / 100) +
        ' de recargo por mora (' + (20 * periods) + ' % del arancel).';
    }
    const stampedTotal = stamps + interest + penalty;
    return {
      ...quote, includeBreakdown: true, registryBase, stampBase, registryModules: modules,
      registryDue: registryDue ? formatDateKey(registryDue) : '', stampDue: stampDue ? formatDateKey(stampDue) : '',
      registryPeriods: periods, registryRateLabel: percent(registryRate),
      disclaimer: 'Estimación al ' + calendar.format(today) + ' en pesos argentinos. Sujeta a valuaciones, mínimos y calendario del Registro. Confirmá los gastos de gestión con Sonia.',
      serviceFeeFormatted: amount.format(fixedServiceFee),
      registryAmountFormatted: amount.format(registry / 100),
      stampedTotalFormatted: amount.format(stampedTotal / 100),
      stampsFormatted: amount.format(stamps / 100),
      interestFormatted: amount.format(interest / 100),
      penaltyFormatted: amount.format(penalty / 100),
      totalFormatted: amount.format((fixedServiceFee * 100 + registry + stampedTotal) / 100),
      registryNote, selladoNote: stampNote
    };
  }

  const api = {
    calculateWebQuote,
    todayInMisiones,
    sellerLabels: Object.freeze(sellerLabels),
    TransferenciaCalculationError,
    calculateTransferencia,
    calcularTransferencia: calculateTransferencia,
    addBusinessDays,
    agregarDiasHabiles: addBusinessDays,
    countBusinessDaysBetween,
    contarDiasHabiles: countBusinessDaysBetween,
    calculateInteres,
    calcularInteresProrrateadoPorMes: calculateInteres,
    calculateMulta,
    calcularMulta: calculateMulta,
    calculateRegistrationRate,
    calcularTasaRegistro: calculateRegistrationRate,
    resolveFechaInstrumentoEfectiva,
    resolveMotoAgeSource,
    resolveMotoRateFromDateDiff,
    formatDateKey
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  globalScope.TransferenciaCalculatorCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
