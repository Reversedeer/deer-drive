import { loaderMarkup } from '../shared/presentation.js';
import { downloadRequest, memoryLimit, isParallelDownloadSize, transferParts } from './parallel.js';

const jobs = new Map();
let slots;

// Share the account's available request slots across files in this tab.
export function createSlots(limit) {
  const waiting = [];
  function release() {
    if (waiting.length) waiting.shift()();
    else limit++;
  }
  return async signal => {
    signal.throwIfAborted();
    if (limit > 0) limit--;
    else await new Promise((resolve, reject) => {
      const resume = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        waiting.splice(waiting.indexOf(resume), 1);
        reject(signal.reason);
      };
      waiting.push(resume);
      signal.addEventListener('abort', abort, { once: true });
    });
    return release;
  };
}

const progressMarkup = loaderMarkup.replace('<path', '<circle class="download-track" cx="24" cy="24" r="18" pathLength="100" transform="rotate(-110 24 24)"/><path');

function paint(job) {
  const { link, file, percent, gate } = job;
  if (!link?.isConnected) return;
  let ring = link.querySelector('.download-progress');
  if (!ring) {
    ring = document.createElement('span');
    ring.className = 'download-progress';
    ring.setAttribute('role', 'progressbar');
    ring.setAttribute('aria-label', file.name);
    ring.innerHTML = progressMarkup;
    link.append(ring);
    link.setAttribute('aria-busy', 'true');
  }
  ring.toggleAttribute('data-paused', Boolean(gate));
  const waiting = percent === null;
  const value = Math.floor(percent ?? 0);
  const label = gate ? '已暂停，点击继续' : waiting ? '准备下载，点击暂停' : value === 100 ? '下载完成' : '点击暂停';
  link.title = (waiting ? '' : value + '% · ') + label + (value === 100 ? '' : ' · Esc 取消');
  link.setAttribute('aria-label', file.name + ' ' + link.title);
  if (waiting) return;
  const wave = ring.querySelector('.loader-wave');
  const track = ring.querySelector('.download-track');
  if (!ring.hasAttribute('aria-valuenow')) {
    // Reset the indeterminate dash before interpolating the first data chunk.
    ring.setAttribute('aria-valuenow', '0');
    ring.setAttribute('data-start', '');
    wave.setAttribute('stroke-dashoffset', 100);
    wave.setAttribute('opacity', 0);
    ring.getBoundingClientRect();
    ring.removeAttribute('data-start');
  }
  ring.setAttribute('aria-valuenow', value);
  // pathLength=100 maps the received percentage directly to the wave.
  // Leave clearance for the rounded caps at both ends of the smooth track.
  wave.setAttribute('stroke-dashoffset', 100 - percent);
  wave.setAttribute('opacity', percent > 0 ? 1 : 0);
  const gap = 20 / 360 * 100;
  track.setAttribute('stroke-dashoffset', percent ? -Math.min(100, percent + 2 * gap) : 0);
  track.setAttribute('opacity', percent < 100 - 2 * gap ? 1 : 0);
}

export function cancelDownload(id) {
  const job = jobs.get(id);
  if (job) remove(job);
}

export function refreshDownloads() {
  for (const job of jobs.values()) {
    job.link = document.querySelector('[data-download-id="' + CSS.escape(job.file.id) + '"]');
    paint(job);
  }
}

function remove(job) {
  if (jobs.get(job.file.id) !== job) return;
  jobs.delete(job.file.id);
  job.controller.abort();
  job.requests.abort();
  job.gate?.resolve();
  clearTimeout(job.timer);
  const { link } = job;
  if (!link) return;
  link.querySelector('.download-progress')?.remove();
  link.removeAttribute('aria-busy');
  link.removeAttribute('title');
  link.setAttribute('aria-label', '下载 ' + job.file.name);
}

export function resetDownloads() {
  for (const job of jobs.values()) remove(job);
  slots = null;
}

export function startDownload(event, link, file, toast, maxConnections = 8) {
  if (!file || event.defaultPrevented || event.button !== 0 || event.ctrlKey ||
      event.shiftKey || event.altKey || event.metaKey || !globalThis.Promise.withResolvers ||
      !globalThis.AbortSignal?.prototype.throwIfAborted || !globalThis.ReadableStream) return;
  event.preventDefault();
  const current = jobs.get(file.id);
  if (current) {
    if (current.percent === 100) return;
    if (current.gate) {
      current.requests = new AbortController();
      current.gate.resolve();
      current.gate = null;
    } else {
      current.gate = Promise.withResolvers();
      current.requests.abort();
    }
    paint(current);
    return;
  }
  slots ??= createSlots(Math.max(1, Math.min(8, maxConnections)));
  const job = { file, link, controller: new AbortController(), requests: new AbortController(), percent: null };
  jobs.set(file.id, job);
  paint(job);
  download(job, link.href, toast);
}

export async function transferSingle(url, size, control, write, report) {
  const { signal } = control;
  await control.ready();
  const release = await control.acquire(signal);
  try {
    const response = await downloadRequest(url, { cache: 'no-store', signal });
    if (response.status !== 200 || Number(response.headers.get('Content-Length')) !== size) {
      await response.body?.cancel();
      throw new Error('文件不可用或大小已变更');
    }
    const reader = response.body.getReader();
    let received = 0;
    while (true) {
      await control.ready();
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > size) throw new Error('文件大小不匹配');
      await write(value);
      report(received);
    }
    if (received !== size) throw new Error('下载不完整');
  } finally {
    release();
  }
}

async function download(job, url, toast) {
  const { file, controller } = job;
  const { signal } = controller;
  const control = { signal, requestSignal: () => job.requests.signal, ready: () => job.gate?.promise, acquire: slots };
  const report = received => {
    if (signal.aborted || job.gate) return;
    const percent = Math.min(99, Math.floor(received * 100 / file.size));
    if (job.percent === percent) return;
    job.percent = percent;
    paint(job);
  };
  let writer;
  try {
    const chunks = [];
    let blob;
    if (file.size > memoryLimit) {
      if (window.showSaveFilePicker) {
        const handle = await window.showSaveFilePicker({ suggestedName: file.name });
        signal.throwIfAborted();
        writer = await handle.createWritable();
      } else {
        // Let the browser spool the stream instead of holding all parts in JS.
        const stream = new TransformStream();
        writer = stream.writable.getWriter();
        blob = new Response(stream.readable).blob();
        blob.catch(() => controller.abort());
      }
    }
    const write = bytes => writer ? writer.write(bytes) : chunks.push(bytes);
    if (isParallelDownloadSize(file.size) && globalThis.hashwasm) {
      const head = await downloadRequest(url, { method: 'HEAD', cache: 'no-store', signal });
      await transferParts(url, file.size, head, control, write, report);
    } else {
      await transferSingle(url, file.size, control, write, report);
    }
    await control.ready();
    signal.throwIfAborted();
    if (writer) await writer.close();
    if (!writer || blob) {
      const output = blob ? await blob : new Blob(chunks, { type: 'application/octet-stream' });
      signal.throwIfAborted();
      const save = document.createElement('a');
      const objectUrl = URL.createObjectURL(output);
      save.href = objectUrl;
      save.download = file.name;
      save.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    }
    signal.throwIfAborted();
    job.percent = 100;
    paint(job);
    job.timer = setTimeout(() => remove(job), 650);
  } catch (error) {
    const cancelled = error.name === 'AbortError' || jobs.get(file.id) !== job;
    remove(job);
    await writer?.abort().catch(() => {});
    if (!cancelled) toast(file.name + ' 下载失败，请重试', true);
  }
}
