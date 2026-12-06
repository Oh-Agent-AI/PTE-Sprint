import { useEffect, useRef } from 'react';

/**
 * <audio> for MediaRecorder output. Chrome's WebM recordings have no duration in the header, so the
 * element reports `Infinity` and the seek bar is unusable. Seeking far past the end once forces the
 * browser to scan the file and compute the real duration; then we rewind.
 */
export function RecordingPlayer({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const a = ref.current;
    if (!a) return;
    const fix = () => {
      if (a.duration !== Infinity && !Number.isNaN(a.duration)) return;
      const onUpdate = () => { a.removeEventListener('timeupdate', onUpdate); a.currentTime = 0; };
      a.addEventListener('timeupdate', onUpdate);
      a.currentTime = 1e9;
    };
    a.addEventListener('loadedmetadata', fix);
    return () => a.removeEventListener('loadedmetadata', fix);
  }, [src]);
  return <audio ref={ref} controls preload="metadata" src={src} />;
}
