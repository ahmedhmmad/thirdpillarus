import { useEffect, useRef, useState } from 'react';
import './email-preview.css';

/** The email in a frame of its own, so that neither page styles the other; no scripts, and its links lead nowhere. As tall as the email. */
export function EmailPreview({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(640);
  const measure = () => {
    const tall = ref.current?.contentDocument?.body?.firstElementChild?.getBoundingClientRect().height;
    if (tall) setHeight(Math.ceil(tall));
  };
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return <iframe ref={ref} className="tp-frame" title={title} sandbox="allow-same-origin" srcDoc={html.replace(/ href="[^"]*"/g, '')} style={{ blockSize: height }} onLoad={measure} />;
}
