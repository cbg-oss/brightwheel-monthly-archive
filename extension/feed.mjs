// Runs in the isolated extension world. Keep all dependencies inside this function.
export function inspectFeed(command, kind = 'photo') {
  const datePattern = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
  const timePattern = /^(\d{1,2}):(\d{2})\s*([AP])\.?\s*M\.?$/i;
  const isVideo = kind === 'video';
  const title = isVideo ? 'Video' : 'Photo';
  const subtitlePattern = isVideo ? /\b(?:was|were) in a video[.!]?$/i : /\b(?:was|were) in a photo[.!]?$/i;
  const mediaPattern = isVideo ? /\.(?:mp4|m3u8)$/i : /\.(?:jpe?g|png|webp|gif|avif|heic|heif)$/i;
  const isVisible = element => Boolean(element?.getClientRects().length);
  const normalize = value => value.trim().replace(/\s+/g, ' ');

  function toDate(label) {
    const match = label.match(datePattern);
    return match && [match[3], match[1].padStart(2, '0'), match[2].padStart(2, '0')].join('-');
  }

  function toTime(label) {
    const match = label.match(timePattern);
    if (!match || +match[1] < 1 || +match[1] > 12 || +match[2] > 59) return null;
    const hours = +match[1] % 12 + (match[3].toUpperCase() === 'P' ? 12 : 0);
    return [String(hours).padStart(2, '0'), match[2]].join(':');
  }

  function filterValue(labelText, parse) {
    const labels = [...document.querySelectorAll('label,legend,span,div')].filter(element =>
      isVisible(element) && normalize(element.textContent).toLowerCase() === labelText);
    for (const label of labels) {
      let control = label.parentElement;
      for (let depth = 0; control && depth < 4 && control !== document.body; depth++, control = control.parentElement) {
        if (control.querySelector('article,video,[class*="activity-card-module-dayLabel-"]')) break;
        const values = new Map();
        const elements = [control, ...control.querySelectorAll('input,span,div,button')];
        for (const element of elements.filter(isVisible)) {
          if (element.closest('[role="option"],[role="listbox"],[role="menu"]')) continue;
          const value = normalize(element.value || element.textContent);
          const parsed = parse(value);
          if (parsed) values.set(JSON.stringify(parsed), parsed);
        }
        if (values.size === 1) return values.values().next().value;
        if (values.size > 1) return null;
      }
    }
    return null;
  }

  function filterDateRange() {
    const pattern = /^(\d{1,2}\/\d{1,2}\/\d{4})\s*(?:[-–—]|to)\s*(\d{1,2}\/\d{1,2}\/\d{4})$/i;
    return filterValue('date range', value => {
      const match = value.match(pattern);
      return match ? {start: toDate(match[1]), end: toDate(match[2])} : null;
    });
  }

  if (command === 'filter') return filterDateRange();
  if (command === 'activity') return filterValue('action type', value => /^(?:photo|video)$/i.test(value) ? value.toLowerCase() : null);

  function mediaURL(value) {
    try {
      const url = new URL(value);
      if (url.origin === 'https://cdn.mybrightwheel.com' &&
          !url.username && !url.password &&
          mediaPattern.test(url.pathname)) {
        return url.href;
      }
    } catch {
      return null;
    }
    return null;
  }

  function videoSource(video) {
    const sources = [video.currentSrc, video.getAttribute('src'), ...[...video.querySelectorAll('source[src]')]
      .map(source => source.src)].map(value => mediaURL(value)).filter(Boolean);
    return sources.find(source => /\.mp4$/i.test(new URL(source).pathname)) || sources[0] || null;
  }

  const dateWithReport = /^(\d{1,2}\/\d{1,2}\/\d{4})\s*Daily Report$|^Daily Report\s*(\d{1,2}\/\d{1,2}\/\d{4})$/i;
  const controlSelector = 'button,[role="button"],[role="listbox"],[role="option"],[role="menu"],label';
  const menuSelector = '[role="listbox"],[role="option"],[role="menu"],[role="dialog"],[role="gridcell"],label';
  const renderedText = element => normalize(element.innerText || element.textContent);
  const nestedLabel = (element, label) => [...element.children].some(child => renderedText(child) === label);

  function headerDate(header) {
    const directText = [...header.childNodes].filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.textContent).join(' ');
    const fullText = renderedText(header);
    const match = fullText.match(dateWithReport);
    return toDate(normalize(directText)) || toDate(fullText) || (match ? toDate(match[1] || match[2]) : null);
  }

  const elements = [...document.querySelectorAll('body *')];
  const markedHeaders = [...document.querySelectorAll('[class*="activity-card-module-dayLabel-"]')].filter(isVisible);
  const dayHeaders = new Map(markedHeaders.map(header => [header, headerDate(header)]));
  if (!dayHeaders.size) {
    // Accept date labels from layouts without Brightwheel's dayLabel class.
    for (const element of elements) {
      const label = normalize(element.textContent);
      if (!(datePattern.test(label) || dateWithReport.test(label)) || !isVisible(element) ||
          nestedLabel(element, label) || [...dayHeaders.keys()].some(header => header.contains(element)) ||
          element.closest(menuSelector) ||
          element.closest('article,[data-activity-id],[data-post-id]') ||
          element.parentElement?.querySelector(':scope > img,:scope > a[href*="cdn.mybrightwheel.com"]')) continue;
      const date = headerDate(element);
      if (date) dayHeaders.set(element, date);
    }
  }

  // Find post titles independently of the date controls.
  const markers = elements.filter(element => {
    const label = normalize(element.textContent);
    return (label === 'Photo' || label === 'Video') && isVisible(element) && !nestedLabel(element, label) &&
      !element.closest(controlSelector);
  });
  const events = [...dayHeaders.keys(), ...markers].sort((left, right) =>
    left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
  );
  let day = null;
  const posts = [];
  const days = [];
  let lastMarker = null;

  for (const marker of events) {
    if (dayHeaders.has(marker)) {
      day = dayHeaders.get(marker);
      if (day) days.push(day);
      lastMarker = marker;
      continue;
    }
    if (normalize(marker.textContent) !== title) continue;

    let card = marker.parentElement;
    let candidate = null;
    let time = null;
    for (let distance = 0; card && distance < 12; distance++, card = card.parentElement) {
      if (events.some(other => other !== marker && card.contains(other) &&
          (dayHeaders.has(other) || !other.closest('a')))) break;

      let cardText = card.innerText || '';
      const media = isVideo ? [...card.querySelectorAll('video')] : [...card.querySelectorAll('img')].filter(image =>
        mediaURL(image.currentSrc || image.src) || image.closest('picture') ||
        (image.naturalWidth >= 96 && image.naturalHeight >= 96));
      const links = isVideo
        ? media.map(videoSource).filter(Boolean)
        : [...card.querySelectorAll('a[href]')].map(anchor => mediaURL(anchor.href)).filter(Boolean);
      if (isVideo) {
        for (const video of media) {
          const player = video.closest('.video-react') || video;
          const playerText = player.innerText?.trim();
          if (playerText) cardText = cardText.replace(playerText, '');
        }
      }
      const lines = cardText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const hasSubtitle = lines.some(line => subtitlePattern.test(line));
      if (!time) {
        const clockElements = [...card.querySelectorAll('*')].filter(element =>
          timePattern.test(normalize(element.textContent)) && isVisible(element)
        );
        const taggedTimes = clockElements.filter(element => element.matches('time'))
          .map(element => toTime(renderedText(element))).filter(Boolean);
        const displayedTimes = new Set(clockElements.map(element => toTime(renderedText(element))).filter(Boolean));
        if (taggedTimes.length === 1) time = taggedTimes[0];
        else if (displayedTimes.size === 1) time = displayedTimes.values().next().value;
      }
      if (hasSubtitle || links.length || (time && media.length)) {
        // Keep the largest shell belonging to just this post so attachments
        // and the caption are included.
        candidate = {card, lines, links, media, time};
      }
    }

    if (!candidate) continue;
    const {lines, links, media} = candidate;
    const firstContent = lines.findIndex(line => line === title || subtitlePattern.test(line));
    const caption = lines.slice(firstContent + 1).filter(line =>
      line !== title && !subtitlePattern.test(line) && !toTime(line) &&
      !/^(?:Daily Report|Like|Unlike|More options|Download|View photo|View video|\d+ likes?)$/i.test(line)
    ).join('\n');
    const activity = candidate.card.closest('[data-activity-id],[data-post-id]')?.dataset;
    const paths = new Map(links.map(url => [new URL(url).pathname, url]));
    // Flag media without a playable link. Never substitute a thumbnail.
    const unmatchedMedia = media.filter(element =>
      !(isVideo ? videoSource(element) : mediaURL(element.closest('a[href]')?.href))
    ).length;
    posts.push({
      date: day, time: candidate.time, caption,
      activityId: activity?.activityId || activity?.postId || '',
      urls: [...paths.values()], unmatchedMedia, kind,
    });
    lastMarker = marker;
  }

  if (command === 'advance' || command === 'reset') {
    const next = [...document.querySelectorAll('button,[role="button"]')].find(element =>
      isVisible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true' &&
      /^(?:load more(?: (?:activities|photos|posts))?|show more (?:activities|photos|posts)|next page)$/i
        .test(normalize(element.innerText || element.getAttribute('aria-label') || ''))
    );
    if (next && command === 'advance') {
      next.click();
      return {advanced: true};
    }
    let scrollContainer = lastMarker?.parentElement;
    while (scrollContainer && !(/auto|scroll/.test(getComputedStyle(scrollContainer).overflowY) &&
      scrollContainer.scrollHeight > scrollContainer.clientHeight + 4)) {
      scrollContainer = scrollContainer.parentElement;
    }
    scrollContainer ||= document.scrollingElement;
    if (command === 'reset') {
      scrollContainer.scrollTop = 0;
      return null;
    }
    const distance = scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight;
    scrollContainer.scrollTop += Math.max(250, scrollContainer.clientHeight * 0.85);
    return {advanced: distance > 4};
  }

  return {days, posts};
}
