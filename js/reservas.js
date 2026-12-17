// El evento del widget es la señal de reserva. No inferirla de clics ni de la URL.
// https://developer.calendly.com/api-docs/overview/embedding/notifying-the-parent-window
(() => {
  const host = document.getElementById('calendly-embed');
  const status = document.getElementById('calendly-status');
  if (!host) return;

  // Calendly usa tanto UUID con guiones como los identificadores de 16
  // caracteres de sus ejemplos de integración.
  const id = '(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-z0-9]{16})';
  const base = '^https://api\\.calendly\\.com/(?:api/v2/)?scheduled_events/';
  const eventUri = new RegExp(base + '(' + id + ')$', 'i');
  const inviteeUri = new RegExp(base + '(' + id + ')/invitees/' + id + '$', 'i');
  const handled = new Set();

  async function onScheduled(message) {
    if (!message.isTrusted || message.origin !== 'https://calendly.com' ||
        message.data?.event !== 'calendly.event_scheduled') return;
    const frame = host.querySelector('iframe');
    if (!frame?.contentWindow || message.source !== frame.contentWindow) return;

    const payload = message.data.payload;
    const uri = payload?.event?.uri;
    const eventId = typeof uri === 'string' && eventUri.exec(uri)?.[1];
    if (!eventId || handled.has(eventId)) return;
    if (payload.invitee != null) {
      const guest = payload.invitee.uri;
      if (typeof guest !== 'string' || inviteeUri.exec(guest)?.[1] !== eventId) return;
    }
    handled.add(eventId);
    status.textContent = 'Calendly registró la llamada. Revisá la confirmación en tu correo.';
    if (!window.crypto?.subtle) {
      // Incluso sin Ads ni Web Crypto, el widget ya validó esta reserva y la
      // deduplicamos en la página. El servidor recibe sólo el código fijo.
      window.recordInteraction?.('calendar_booking', 'calendly');
      return;
    }

    // Un identificador por evento, sin pasarle a Ads ni a Web Storage la
    // URL de Calendly, nombres, respuestas ni datos de contacto.
    const bytes = new TextEncoder().encode('gestoria-sonia:reserva:' + eventId);
    const digest = await window.crypto.subtle.digest('SHA-256', bytes);
    const transactionId = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    try {
      const key = 'reserva-ads:' + transactionId;
      if (window.sessionStorage.getItem(key)) return;
      window.sessionStorage.setItem(key, '1');
    } catch {
      // Si el navegador bloquea el almacenamiento, Ads puede deduplicar por transaction_id.
    }
    window.recordInteraction?.('calendar_booking', 'calendly');
    if (typeof window.gtag !== 'function') return;
    window.gtag('event', 'conversion', {
      send_to: 'AW-18100857997/0BdnCMinu6AcEI3ZlLdD',
      transaction_id: transactionId
    });
  }

  window.addEventListener('message', onScheduled);
  try {
    window.Calendly.initInlineWidget({
      url: 'https://calendly.com/francomakoski3/30min?hide_gdpr_banner=1',
      parentElement: host,
      resize: true
    });
  } catch {
    host.hidden = true;
    status.textContent = 'No se pudo cargar el calendario. Usá el enlace para abrir Calendly en otra pestaña.';
  }
})();
