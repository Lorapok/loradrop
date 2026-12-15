(() => {
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = gtag;

  const saved = localStorage.getItem('loradrop_ga_consent');
  gtag('consent', 'default', {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: saved === 'granted' ? 'granted' : 'denied',
  });
  gtag('js', new Date());
  gtag('config', 'G-C6E7QEG63P', { anonymize_ip: true });

  if (saved) return;

  const showBanner = () => {
    const bar = document.createElement('div');
    bar.className = 'consent-pill';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Analytics preference');
    bar.innerHTML = `
      <span>We use privacy-friendly Google Analytics (GA4) only if you allow it. <a href="/privacy">Privacy Policy</a></span>
      <div class="consent-actions">
        <button type="button" class="btn btn-sm btn-ghost" id="gaDecline">Decline</button>
        <button type="button" class="btn btn-sm btn-primary" id="gaAccept">Allow</button>
      </div>
    `;
    document.body.appendChild(bar);

    bar.querySelector('#gaAccept').addEventListener('click', () => {
      localStorage.setItem('loradrop_ga_consent', 'granted');
      gtag('consent', 'update', { analytics_storage: 'granted' });
      bar.remove();
    });
    bar.querySelector('#gaDecline').addEventListener('click', () => {
      localStorage.setItem('loradrop_ga_consent', 'denied');
      gtag('consent', 'update', { analytics_storage: 'denied' });
      bar.remove();
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', showBanner);
  } else {
    showBanner();
  }
})();
