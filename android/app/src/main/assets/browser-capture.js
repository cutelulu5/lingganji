// Run once in the top frame, only in response to the native save button.
// Return a bounded article, never the whole document, forms, scripts or browser storage.
(() => {
  'use strict';
  const pick = (selectors, within = document) => {
    for (const selector of selectors) {
      for (const node of within.querySelectorAll(selector)) {
        if (shown(node) && node.textContent.trim()) return node;
      }
    }
  };
  const shown = (node) => {
    if (!node || node.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
    const style = getComputedStyle(node);
    return (
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      style.opacity !== '0' &&
      (node.getClientRects().length > 0 || style.display === 'contents')
    );
  };
  const esc = (s) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const line = (s) => (s || '').trim().replace(/\s+/g, ' ');
  const webUrl = (value) => {
    if (!value || value.length > 8192) return '';
    try {
      const u = new URL(value, document.baseURI);
      return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : '';
    } catch {
      return '';
    }
  };
  const zhihu = /(^|\.)zhihu\.com$/i.test(location.hostname);
  const pin = zhihu && /^\/pin\/\d+/.test(location.pathname);
  const xhs = /(^|\.)xiaohongshu\.com$/i.test(location.hostname);
  const challenge =
    /安全验证|完成验证|请先登录|验证后继续|访问受限|验证您的身份|请输入验证码|操作过于频繁|访问频次异常|just a moment|checking your browser|verify you are human|access denied|^40[134]\b|^50[0234]\b/i;
  if (
    !document.body ||
    document.querySelector('#zh-zse-ck, #wappoc_appmsgcaptcha') ||
    /\/(?:signin|login|captcha|verify|challenge)(?:\/|$)/i.test(location.pathname) ||
    challenge.test(document.title) ||
    [
      ...document.querySelectorAll(
        'input[type=password],iframe[src*="captcha"],input[autocomplete="one-time-code"]'
      ),
    ].some(shown)
  ) {
    return { error: 'verify' };
  }

  const skip = [
    'script',
    'style',
    'nav',
    'aside',
    'footer',
    'form',
    'button',
    'input',
    'textarea',
    'select',
    'dialog',
    'iframe',
    'noscript',
    'svg',
    'canvas',
    'video',
    'audio',
    'object',
    'embed',
    'template',
    '[contenteditable]:not([contenteditable=false])',
    '[role=button]',
    '[role=navigation]',
    '[role=dialog]',
    '.comment',
    '.comments',
    '#comments',
    '.CommentItem',
    '.Comments-container',
    '.CommentList',
    '.RichContent-actions',
    '.AuthorInfo',
    '.Avatar',
    '.WechatShareImage',
    '.advertisement',
    '.ads',
    '.related-posts',
    '.recommend',
    '.sidebar',
    '.toolbar',
    '.reward',
    '.share',
    '.PinContentItemFooter',
    '.PinOIABanner',
    '.RichContent-collapsedText',
    '.RichContent-collapsedIcon',
    '.ContentItem-actions',
    '.follow-button',
    '.zs-footer',
    '.reward_area',
    '.qr_code_pc',
    '.js_reward_area',
  ].join(',');
  let root, gallery;
  if (pin) {
    // Zhihu mobile keeps the carousel *outside* the text. Desktop uses a second RichText.
    root = pick([
      '.PinContentItem-wrap .ztext',
      '.PinItem .RichContent-inner .RichText',
      '.PinItem .RichContent-inner',
      '.PinDetail .RichText',
      'main .ztext',
      'main article',
    ]);
    // More cards can be inserted below the pin after load. Never use the whole feed.
    gallery =
      root?.closest('.PinItem')?.querySelector('.RichContent') ||
      root?.closest('main')?.querySelector('.NoIdeaSwiper-Container, .NoIdeaSwiper-Wrapper') ||
      root?.closest('.PinContentItem-wrap')?.querySelector('.swiper-wrapper');
  } else if (zhihu) {
    root = pick([
      '.Post-RichTextContainer .RichText',
      '.Post-RichTextContainer',
      '.Post-RichText',
      '.QuestionAnswer-content .RichContent-inner',
      '.AnswerItem .RichContent-inner',
      '.RichContent-inner',
      '.RichText.ztext',
      'article .ztext',
      'article',
    ]);
  } else if (xhs) {
    root = pick([
      '#detail-desc',
      '.note-content .desc',
      '.note-view-container .desc',
      '.note-text',
      'article',
    ]);
    gallery = document.querySelector(
      '.note-slider, .note-slider-img, .note-image-box, .swiper-wrapper, .media-container'
    );
  } else {
    root = pick([
      '#js_content',
      '.rich_media_content',
      '[itemprop="articleBody"]',
      '#article_content',
      '.article-content',
      '.article-body',
      '.post-content',
      '.entry-content',
      '.markdown-body',
      '.rich-text',
      '.RichText',
      '.post-body',
      '.content__article-body',
      '#content_views',
      '#article-body',
    ]);
    if (!root) {
      const candidates = [...document.querySelectorAll('article, main, [role=main], #content')].slice(
        0,
        40
      );
      let best = 0;
      for (const node of candidates) {
        if (!shown(node) || node.closest(skip)) continue;
        const text = node.innerText.trim();
        const links = [...node.querySelectorAll('a')]
          .slice(0, 1000)
          .reduce((n, link) => n + link.textContent.trim().length, 0);
        const score = (text.length - links) * (node.matches('article') ? 1.3 : 1);
        if (score > best) {
          best = score;
          root = node;
        }
      }
    }
    if (!root) {
      const p = [...document.querySelectorAll('p')]
        .slice(0, 500)
        .filter((n) => shown(n) && !n.closest(skip) && n.innerText.length > 40)
        .sort((a, b) => b.innerText.length - a.innerText.length)[0];
      if (p && p.parentElement.innerText.length > 120) root = p.parentElement;
    }
  }
  if (!root || root.closest(skip) || !shown(root)) return { error: 'empty' };
  const text = root.innerText.trim();
  if (text.length < 2 || (text.length < 600 && challenge.test(text))) return { error: 'verify' };
  if (
    /^(登录|注册|登录\s*[/或]\s*注册|账号登录|验证码登录|sign in|log in|not found|页面不存在|内容已删除|正在加载)[\s…!.。]*$/i.test(
      text
    ) ||
    (root.matches('main,[role=main],#content,body') &&
      text.length < 18 &&
      !root.querySelector('article,p'))
  )
    return { error: 'empty' };
  if (
    root.closest('.RichContent.is-collapsed, .is-collapsed, .RichContent--collapsed') ||
    [...root.querySelectorAll('button,[role=button]')].some(
      (n) => shown(n) && /展开全文|展开阅读全文|登录后阅读|付费阅读/.test(n.innerText)
    )
  ) {
    return { error: 'expand' };
  }
  const titleNode = pick([
    '#activity-name',
    '.Post-Title',
    '.QuestionHeader-title',
    '#detail-title',
    'article h1',
    'h1',
  ]);
  let title = line(
    titleNode?.innerText ||
      document.querySelector('meta[property="og:title"]')?.content ||
      document.title
  );
  if (pin) {
    const first = text
      .split(/\n|[|｜]/)
      .map(line)
      .find(Boolean);
    title = (first && first.length <= 70 ? first : title.split(/[|｜]/)[0] || first || '').trim();
    title = title.replace(/^.{1,50}的想法[:：]\s*/, '').replace(/\s*-\s*知乎$/, '');
  }
  const author = line(
    pick([
      '.PinContentItem-wrap .AuthorInfo-name',
      '.PinItem .AuthorInfo-name',
      '.AuthorInfo-name',
      '#js_name',
      '.author-wrapper .name',
      '[rel=author]',
      '.author-name',
      '.byline',
      '.author',
    ])?.innerText || document.querySelector('meta[name=author]')?.content
  );
  const images = [],
    slots = new Map();
  let encoded = 0,
    extra = false;
  const photo = (img, inGallery = false) => {
    const css = getComputedStyle(img);
    if (
      css.display === 'none' ||
      css.visibility === 'hidden' ||
      img.closest(skip) ||
      /avatar|icon|emoji|logo|badge|qrcode|qr-code|loading/i.test(img.className) ||
      ['0', '1'].includes(img.getAttribute('width'))
    )
      return '';
    const lazy = ['data-original', 'data-actualsrc', 'data-src', 'data-lazy-src', 'data-original-src']
      .map((attr) => webUrl(img.getAttribute(attr)))
      .find(Boolean);
    const loaded = webUrl(img.currentSrc) || webUrl(img.getAttribute('src'));
    const url = lazy || loaded || '';
    if (!lazy && img.naturalWidth && Math.min(img.naturalWidth, img.naturalHeight) < 16) return '';
    const key = url || img.currentSrc || img.src;
    if (!key) return '';
    const tag = (index) =>
      '<img src="https://capture.invalid/' + index + '"' + (inGallery ? ' data-gallery' : '') + '>';
    // Keep repeated illustrations in the text, but ignore carousel clones.
    if (slots.has(key)) return inGallery ? '' : tag(slots.get(key));
    if (images.length >= 12) {
      extra = true;
      return '';
    }
    // Preserve already rendered inline, blob and same-origin images when canvas permits it.
    // Cross-origin photos are fetched by Android over HTTPS, without WebView credentials.
    let data = '';
    if (
      img.complete &&
      img.naturalWidth >= 16 &&
      img.naturalHeight >= 16 &&
      encoded < 1500000 &&
      (!url || (url === loaded && (new URL(url).origin === location.origin || img.crossOrigin)))
    ) {
      try {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const jpg = canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
        if (jpg && encoded + jpg.length <= 1500000) {
          data = jpg;
          encoded += jpg.length;
        }
      } catch {
        /* canvas is unavailable for this source */
      }
    }
    if (!url && !data) {
      extra = true;
      return '';
    }
    const index = images.push({ url, fallback: loaded !== url ? loaded : '', data }) - 1;
    slots.set(key, index);
    return tag(index);
  };
  const tags = new Set(
    'p section div h1 h2 h3 h4 h5 h6 ul ol li strong b em i del s u a blockquote pre code table thead tbody tr th td figure figcaption hr br sup sub span'.split(
      ' '
    )
  );
  let count = 0;
  const visit = (node, depth) => {
    if (++count > 45000 || depth > 120) throw new RangeError();
    if (node.nodeType === 3) return esc(node.nodeValue);
    if (node.nodeType !== 1 || node.matches(skip)) return '';
    if (node.tagName === 'IMG' && !node.matches('.ztext-math,.math-formula,[data-latex],[data-formula]'))
      return photo(node);
    const formula = node.matches(
      '.katex,.katex-display,math,.ztext-math,.math-formula,[data-formula],[data-tex],[data-latex],.inline-equation,.block-equation'
    );
    if (!shown(node)) return '';
    if (formula) {
      const tex =
        node.getAttribute('data-formula') ||
        node.getAttribute('data-latex') ||
        node.getAttribute('data-tex') ||
        node.querySelector('annotation[encoding="application/x-tex"]')?.textContent ||
        node.getAttribute('alttext') ||
        node.getAttribute('alt');
      const block = node.matches(
        '.block-equation,.katex-display,[display=block],[data-formula-type*=block]'
      );
      const attr = block ? ' data-formula-type="block"' : '';
      if (tex && tex.length <= 4096) return '<span data-formula="' + esc(tex) + '"' + attr + '></span>';
      const img = node.tagName === 'IMG' ? node : node.querySelector('img');
      if (img) return '<span class="inline-equation"' + attr + '>' + photo(img) + '</span>';
    }
    let tag = node.localName,
      attrs = '';
    if (tag === 'hr' || tag === 'br') return '<' + tag + '>';
    if (tag === 'a') {
      const link = webUrl(node.getAttribute('href'));
      if (link) attrs = ' href="' + esc(link) + '"';
      else tag = '';
    }
    const children = Array.from(node.childNodes, (child) => visit(child, depth + 1)).join('');
    if (!children || !tags.has(tag)) return children;
    return '<' + tag + attrs + '>' + children + '</' + tag + '>';
  };
  try {
    let body = visit(root, 0);
    if (gallery) {
      for (const img of gallery.querySelectorAll('img')) {
        if (!root.contains(img)) body += photo(img, true);
      }
    }
    const html =
      '<title>' +
      esc(title.slice(0, 260)) +
      '</title><meta name="author" content="' +
      esc(author.slice(0, 90)) +
      '"><article>' +
      body +
      '</article>';
    if (html.length > 1500000) return { error: 'large' };
    return { html, images, extra };
  } catch {
    return { error: 'large' };
  }
})();
