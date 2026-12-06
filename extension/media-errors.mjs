export class MediaError extends Error {
  constructor(message, reason = 'unsupported') {
    super(message);
    this.reason = reason;
  }
}

export function httpError(kind, status) {
  if (status === 401 || status === 403) return new MediaError(kind + ' link expired or was denied (HTTP ' + status + ')', 'expired');
  const reason = status === 408 || status === 429 || status >= 500 ? 'transient' : 'http';
  return new MediaError(kind + ' request failed (HTTP ' + status + ')', reason);
}

export function storageError(message, error) {
  if (error.name === 'QuotaExceededError') return new MediaError(message + ' · disk or storage quota is full', 'blocked');
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return new MediaError(message + ' · Chrome needs folder write access', 'blocked');
  }
  return new MediaError(message, 'transient');
}
