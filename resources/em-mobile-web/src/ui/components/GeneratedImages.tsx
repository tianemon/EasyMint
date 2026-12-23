import { useState, useEffect, useRef } from 'react';
import { startImageDots } from '../../../../../app/renderer/src/components/image-dot-canvas';
import { imageCalls, useGeneratedImages } from '../../core/generated-images';
import type { TurnView } from '../../core/turns';
import { ChatDialog } from './ChatDialog';

function Dots({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => startImageDots(ref.current, id, true), [id]);
  return (
    <canvas ref={ref} width={360} height={640} className="generation-dots" role="status" aria-label="正在生成图像" />
  );
}

function Result({ id, finished }: { id: string; finished: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [selected, select] = useState('');
  const [started] = useState(!finished);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), {
      rootMargin: '120px',
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const [requested,setRequested]=useState(false);
  useEffect(()=>{if(visible&&finished)setRequested(true)},[visible,finished]);
  const images = useGeneratedImages(id, requested && finished);
  return (
    <div ref={ref} className={finished ? 'generated-result' : 'generated-wait'}>
      {visible && !images && started && <Dots id={id} />}
      {images?.map((src, i) => (
        <button key={i} type="button" onClick={() => select(src)} className="generated-open">
          <img alt={'生成图像 ' + (i + 1)} src={src} />
        </button>
      ))}
      {images?.length === 0 && <span>图片暂不可用</span>}
      {selected && (
        <ChatDialog title="生成图像" onClose={() => select('')}>
          <img className="chat-attachment-full" src={selected} alt="生成图像" />
        </ChatDialog>
      )}
    </div>
  );
}

export function GeneratedImages({ turn }: { turn: TurnView }) {
  return (
    <>
      {imageCalls(turn).map(([id, finished]) => (
        <Result key={id} id={id} finished={finished} />
      ))}
    </>
  );
}
