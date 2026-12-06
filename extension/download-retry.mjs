import {mediaKey} from './archive.mjs';
import {MediaError} from './media-errors.mjs';

export async function savePass(items, {save, progress, pause}) {
  const result = {saved: 0, existing: 0, failures: []};
  for (const [index, item] of items.entries()) {
    progress(index + 1, items.length);
    try {
      const outcome = await save(item);
      result[outcome]++;
      if (outcome === 'existing') continue;
    } catch (error) {
      const failure = error instanceof MediaError ? error : new MediaError('Chrome could not finish saving this item', 'transient');
      result.failures.push({item, reason: failure.reason, message: failure.message});
    }
    await pause(150);
  }
  return result;
}

export function splitRetries(failures, posts, automatic) {
  const freshLinks = new Map();
  for (const post of posts) {
    for (const url of post.urls) freshLinks.set(mediaKey(post, url), url);
  }
  const retry = [];
  const remaining = [];
  for (const failure of failures) {
    const {item, reason} = failure;
    const refreshed = freshLinks.get(mediaKey(item, item.url));
    const canRetry = reason === 'expired' ? refreshed && refreshed !== item.url :
      (!automatic || reason === 'transient');
    if (canRetry) retry.push({...item, url: refreshed || item.url});
    else remaining.push(failure);
  }
  return {retry, remaining};
}
