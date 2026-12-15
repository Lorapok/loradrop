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

  const injectStyles = () => {
    if (document.getElementById('loradrop-consent-css')) return;
    const style = document.createElement('style');
    style.id = 'loradrop-consent-css';
    style.textContent = `
      .loradrop-consent {
        position: fixed;
        bottom: 16px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 90;
        width: min(560px, calc(100% - 24px));
        background: var(--surface-solid, #fffdf9);
        color: var(--ink, #1d2d24);
        border: 1px solid var(--border, rgba(34, 84, 61, 0.16));
        border-radius: 22px;
        padding: 12px 16px;
        box-shadow: 0 18px 40px rgba(15, 25, 20, 0.16);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px 14px;
        font-family: ui-rounded, 'SF Pro Rounded', 'Nunito', 'Segoe UI', system-ui, sans-serif;
        font-size: 0.84rem;
        line-height: 1.4;
      }
      .loradrop-consent-copy {
        display: flex;
        align-items: center;
        gap: 9px;
        flex: 1 1 260px;
      }
      .loradrop-consent-copy a {
        color: var(--brand-deep, #187d55);
        font-weight: 800;
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .loradrop-consent-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-left: auto;
      }
      .loradrop-consent-btn {
        border: 1px solid transparent;
        border-radius: 999px;
        padding: 7px 14px;
        font-family: inherit;
        font-size: 0.82rem;
        font-weight: 800;
        cursor: pointer;
        transition: transform 0.14s ease, opacity 0.14s ease;
      }
      .loradrop-consent-btn:hover { transform: translateY(-1px); }
      .loradrop-consent-decline {
        background: var(--surface-soft, #f3f9f5);
        color: var(--ink-muted, #586d61);
        border-color: var(--border, rgba(34, 84, 61, 0.16));
      }
      .loradrop-consent-allow {
        background: linear-gradient(135deg, var(--brand, #26a673), var(--brand-deep, #187d55));
        color: #ffffff;
        box-shadow: 0 6px 14px rgba(38, 166, 115, 0.25);
      }
      @media (max-width: 520px) {
        .loradrop-consent {
          bottom: 10px;
          padding: 11px 13px;
        }
        .loradrop-consent-actions {
          width: 100%;
          justify-content: flex-end;
        }
      }
    `;
    document.head.appendChild(style);
  };

  const showBanner = () => {
    injectStyles();
    const bar = document.createElement('div');
    bar.className = 'loradrop-consent';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Analytics preference');
    bar.innerHTML = `
      <div class="loradrop-consent-copy">
        <span aria-hidden="true">📊</span>
        <span>Privacy-friendly Google Analytics (GA4) only runs if you allow it. <a href="/privacy">Privacy Policy</a></span>
      </div>
      <div class="loradrop-consent-actions">
        <button type="button" class="loradrop-consent-btn loradrop-consent-decline" id="gaDecline">Decline</button>
        <button type="button" class="loradrop-consent-btn loradrop-consent-allow" id="gaAccept">Allow</button>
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
