import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Field } from '../../ui/Field';
import { cardDigest, tokenReady } from './scan-model';

// The Barcode Detection API is not in the DOM typings; only this much is used.
interface Detector { detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>> }
type DetectorCtor = new (opts: { formats: string[] }) => Detector;
const detectorCtor = (): DetectorCtor | undefined => (globalThis as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;

const POLL_MS = 300;

/**
 * The scan area: the camera with `BarcodeDetector` when the browser has it, and always a typed-token field (the card's
 * code can be typed or pasted when there is no camera or no permission). No library; only a digest goes to `onHash` once.
 */
export function Scanner({ onHash, busy }: { onHash: (hash: string) => void; busy: boolean }) {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<'none' | 'on' | 'denied'>(detectorCtor() ? 'on' : 'none');
  const [text, setText] = useState('');
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const send = useRef(onHash);
  send.current = onHash;
  // The camera keeps seeing the same card: a value already sent is not sent again by the camera (typing it is the retry).
  const lastSent = useRef('');

  const active = useRef(false);
  const hashing = useRef(false);
  const [failed, setFailed] = useState(false);
  const submitCard = async (raw: string, camera: boolean) => {
    if (hashing.current || busyRef.current) return;
    hashing.current = true;
    try {
      const hash = await cardDigest(raw);
      if (!active.current || (camera && hash === lastSent.current)) return;
      lastSent.current = hash;
      busyRef.current = true;
      setFailed(false);
      send.current(hash);
    } catch {
      if (active.current) setFailed(true);
    } finally {
      hashing.current = false;
    }
  };

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    const Ctor = detectorCtor();
    if (!Ctor || !navigator.mediaDevices?.getUserMedia) { setCamera('none'); return; }
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let gone = false;
    const detector = new Ctor({ formats: ['qr_code'] });
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then((s) => {
      if (gone) { s.getTracks().forEach((x) => x.stop()); return; }
      stream = s;
      const v = video.current;
      if (!v) return;
      v.srcObject = s;
      void v.play().catch(() => undefined);
      timer = setInterval(() => {
        if (busyRef.current || v.readyState < 2) return;
        detector.detect(v).then((found) => {
          const raw = found[0]?.rawValue;
          if (raw && !gone) void submitCard(raw, true);
        }).catch(() => undefined);
      }, POLL_MS);
    }).catch(() => { if (!gone) setCamera('denied'); });
    return () => { gone = true; if (timer) clearInterval(timer); stream?.getTracks().forEach((x) => x.stop()); };
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (tokenReady(text) && !busy) { void submitCard(text, false); setText(''); }
  };

  return (
    <div className="sc-scanner">
      <div className="sc-viewfinder">
        {camera === 'on' && <video ref={video} className="sc-video" muted playsInline aria-label={t('scan.pointCamera')} />}
        <div className="sc-frame" aria-hidden="true" />
        <span className="sc-viewfinder-text">{camera === 'none' ? t('scan.noCamera') : camera === 'denied' ? t('scan.cameraDenied') : t('scan.pointCamera')}</span>
      </div>
      {failed && <p role="alert">{t('common.error')}</p>}
      <form onSubmit={submit} className="sc-token" noValidate>
        <Field id="sc-token" label={t('scan.tokenLabel')}>
          {(id) => <input id={id} type="text" dir="ltr" autoComplete="off" autoCapitalize="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />}
        </Field>
        <span className="sc-hint">{t('scan.tokenHint')}</span>
        <button type="submit" className="primary large" disabled={!tokenReady(text) || busy}>{t(busy ? 'scan.looking' : 'scan.lookUp')}</button>
      </form>
    </div>
  );
}
