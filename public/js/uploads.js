const MAX_SIZE = 5 * 1024 * 1024;
export function validateFiles(files, existing = []) {
  const merged = [...existing, ...files];
  if (merged.length > 5) throw new Error('Mỗi tin nhắn tối đa 5 tệp.');
  for (const file of merged) {
    if (!file.size || file.size > MAX_SIZE) throw new Error('Mỗi tệp phải có dữ liệu và không quá 5 MiB.');
    if ([...file.name].length > 255 || /[/\\\0]/.test(file.name)) throw new Error('Tên tệp không hợp lệ hoặc quá dài.');
  }
  return merged;
}
export async function encodeFiles(files) {
  return Promise.all(files.map(file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({attachment: String(reader.result).split(',')[1], fileName: file.name});
    reader.onerror = () => reject(new Error('Không thể đọc tệp đã chọn.'));
    reader.readAsDataURL(file);
  })));
}
let recording = null;
export function isRecording() { return Boolean(recording); }
export async function startRecording(onStop) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Trình duyệt chưa hỗ trợ ghi âm. Hãy dùng HTTPS hoặc localhost.');
  const stream = await navigator.mediaDevices.getUserMedia({audio: true});
  try {
    const options = MediaRecorder.isTypeSupported('audio/webm') ? {mimeType: 'audio/webm'} : undefined;
    const recorder = new MediaRecorder(stream, options);
    const session = {recorder, stream, chunks: [], canceled: false};
    recording = session;
    recorder.ondataavailable = event => {
      if (event.data.size) session.chunks.push(event.data);
      if (session.chunks.reduce((sum, chunk) => sum + chunk.size, 0) > MAX_SIZE) stopRecording(true);
    };
    recorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      if (recording === session) recording = null;
      if (!session.canceled) {
        const blob = new Blob(session.chunks, {type: recorder.mimeType});
        const extension = recorder.mimeType.includes('ogg') ? 'ogg' : recorder.mimeType.includes('mp4') ? 'm4a' : 'webm';
        onStop(new File([blob], `voice.${extension}`, {type: blob.type}));
      } else onStop(null);
    };
    recorder.onerror = () => { session.canceled = true; stream.getTracks().forEach(track => track.stop()); recording = null; onStop(null); };
    recorder.start(1000);
  } catch (error) { stream.getTracks().forEach(track => track.stop()); throw error; }
}
export function stopRecording(cancel = false) {
  if (!recording) return;
  const session = recording;
  session.canceled = cancel;
  // Release microphone synchronously, including navigation/unload and cancellation.
  session.stream.getTracks().forEach(track => track.stop());
  if (session.recorder.state !== 'inactive') session.recorder.stop();
  else recording = null;
}
window.addEventListener('pagehide', () => stopRecording(true));
