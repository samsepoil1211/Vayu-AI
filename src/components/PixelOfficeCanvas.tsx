import { useEffect, useRef } from 'react';

export interface OfficeAgent {
  id: string;
  name: string;
  color: string;
  action: string;
  status: 'planning' | 'working' | 'waiting for me' | 'done' | 'failed';
}

interface PixelOfficeCanvasProps {
  assistantName: string;
  accentHex: string;
  agents: OfficeAgent[];
}

interface SpritePos {
  x: number;
  y: number;
  tx: number;
  ty: number;
  color: string;
  name: string;
  action: string;
  status: OfficeAgent['status'];
}

function drawPixelChar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  bob: number,
  s: number,
) {
  // Shadow
  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.fillRect(x - 6 * s, y + 10 * s, 12 * s, 3 * s);
  // Legs
  ctx.fillStyle = '#1f2c44';
  ctx.fillRect(x - 4 * s, y + 5 * s, 3 * s, 5 * s);
  ctx.fillRect(x + 1 * s, y + 5 * s, 3 * s, 5 * s);
  // Body (accent suit)
  ctx.fillStyle = color;
  ctx.fillRect(x - 5 * s, y - 3 * s + bob, 10 * s, 8 * s);
  // Chest core pixel
  ctx.fillStyle = '#e6f0ff';
  ctx.fillRect(x - 1 * s, y + bob, 2 * s, 2 * s);
  // Head
  ctx.fillStyle = '#d9b59c';
  ctx.fillRect(x - 4 * s, y - 10 * s + bob, 8 * s, 7 * s);
  // Visor / eyes
  ctx.fillStyle = '#04070f';
  ctx.fillRect(x - 3 * s, y - 7 * s + bob, 2 * s, 2 * s);
  ctx.fillRect(x + 1 * s, y - 7 * s + bob, 2 * s, 2 * s);
}

function drawDesk(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  accent: string,
  active: boolean,
  isMain: boolean,
) {
  // Desk shadow
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.fillRect(x + 4, y + 6, w, h);
  // Desk surface
  ctx.fillStyle = isMain ? '#132744' : '#0f1f38';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = active ? accent : '#1e3a66';
  ctx.lineWidth = active ? 2 : 1;
  ctx.strokeRect(x, y, w, h);
  // Monitor
  const mw = Math.round(w * 0.44);
  const mx = x + Math.round((w - mw) / 2);
  ctx.fillStyle = active ? accent : '#163056';
  ctx.fillRect(mx, y + 6, mw, 10);
  ctx.fillStyle = active ? 'rgba(230,240,255,0.6)' : 'rgba(100,130,170,0.35)';
  ctx.fillRect(mx + 3, y + 9, mw - 6, 4);
  // Keyboard
  ctx.fillStyle = '#070e1a';
  ctx.fillRect(mx + 4, y + 20, mw - 8, 5);
}

export function PixelOfficeCanvas({ assistantName, accentHex, agents }: PixelOfficeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spritesRef = useRef<Map<string, SpritePos>>(new Map());
  const dataRef = useRef({ assistantName, accentHex, agents });
  dataRef.current = { assistantName, accentHex, agents };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let time = 0;
    let last = performance.now();

    const resize = () => {
      const rect = canvas.parentElement?.getBoundingClientRect();
      if (!rect) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(320, Math.round(rect.width * dpr));
      canvas.height = Math.max(220, Math.round(rect.height * dpr));
    };
    resize();
    window.addEventListener('resize', resize);

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      time += dt;

      const { assistantName: aName, accentHex: acc, agents: list } = dataRef.current;
      const W = canvas.width;
      const H = canvas.height;
      const s = Math.max(1.4, Math.min(2.6, W / 420));

      // Floor base & isometric-feeling pixel tile grid
      ctx.fillStyle = '#060d19';
      ctx.fillRect(0, 0, W, H);
      const tile = Math.round(28 * s);
      ctx.strokeStyle = 'rgba(47, 139, 255, 0.08)';
      ctx.lineWidth = 1;
      for (let x = 0; x < W; x += tile) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
        ctx.stroke();
      }
      for (let y = 0; y < H; y += tile) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }

      // Top glass wall strip
      ctx.fillStyle = '#0a1628';
      ctx.fillRect(0, 0, W, 38 * s / 1.8);
      ctx.strokeStyle = '#17325a';
      ctx.beginPath();
      ctx.moveTo(0, 38 * s / 1.8);
      ctx.lineTo(W, 38 * s / 1.8);
      ctx.stroke();

      // Main assistant command desk at top center
      const mainW = Math.round(128 * s * 0.72);
      const mainH = Math.round(42 * s * 0.72);
      const mainX = Math.round(W / 2 - mainW / 2);
      const mainY = Math.round(H * 0.24);
      drawDesk(ctx, mainX, mainY, mainW, mainH, acc, true, true);
      drawPixelChar(ctx, W / 2, mainY - 8 * s, acc, Math.sin(time * 2.4) * 1.2, s * 0.9);
      ctx.fillStyle = '#e6f0ff';
      ctx.font = `700 ${Math.round(11 * s * 0.78)}px Rajdhani, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(aName.toUpperCase(), W / 2, mainY + mainH + 16);

      // Four agent workstations (empty when idle; populated & animated when active)
      const desks = [
        { x: W * 0.2, y: H * 0.62 },
        { x: W * 0.4, y: H * 0.62 },
        { x: W * 0.6, y: H * 0.62 },
        { x: W * 0.8, y: H * 0.62 },
      ];
      const dW = Math.round(92 * s * 0.72);
      const dH = Math.round(34 * s * 0.72);

      // Sync sprite targets
      const liveIds = new Set(list.map((a) => a.id));
      for (const [id] of spritesRef.current) {
        if (!liveIds.has(id)) spritesRef.current.delete(id);
      }

      desks.forEach((d, idx) => {
        const ag = list[idx];
        const dx = Math.round(d.x - dW / 2);
        const dy = Math.round(d.y);
        drawDesk(ctx, dx, dy, dW, dH, ag?.color || acc, Boolean(ag), false);
        ctx.fillStyle = ag ? '#e6f0ff' : 'rgba(230,240,255,0.28)';
        ctx.font = `600 ${Math.round(10 * s * 0.78)}px Rajdhani, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(ag ? ag.name.toUpperCase() : `DESK 0${idx + 1} · IDLE`, d.x, dy + dH + 14);

        if (ag) {
          let sp = spritesRef.current.get(ag.id);
          if (!sp) {
            sp = {
              x: W * 0.06,
              y: H * 0.86,
              tx: d.x,
              ty: dy - 6 * s,
              color: ag.color || acc,
              name: ag.name,
              action: ag.action,
              status: ag.status,
            };
            spritesRef.current.set(ag.id, sp);
          }
          sp.tx = d.x;
          sp.ty = dy - 6 * s;
          sp.action = ag.action;
          sp.status = ag.status;
          sp.x += (sp.tx - sp.x) * Math.min(1, dt * 3.5);
          sp.y += (sp.ty - sp.y) * Math.min(1, dt * 3.5);

          const walking = Math.hypot(sp.tx - sp.x, sp.ty - sp.y) > 4;
          const bob = Math.sin(time * (walking ? 12 : 3.2)) * (walking ? 3 : 1.1);
          drawPixelChar(ctx, sp.x, sp.y, sp.color, bob, s * 0.78);

          // Speech bubble with live action
          const msg = ag.action.length > 26 ? `${ag.action.slice(0, 25)}…` : ag.action;
          ctx.font = `500 ${Math.round(10 * s * 0.75)}px Rajdhani, sans-serif`;
          const tw = ctx.measureText(msg).width + 18;
          const bx = Math.max(12, Math.min(W - tw - 12, sp.x - tw / 2));
          const by = sp.y - 34 * s * 0.78;
          ctx.fillStyle = 'rgba(10,22,40,0.92)';
          ctx.strokeStyle = ag.status === 'waiting for me' ? '#ffc247' : sp.color;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.roundRect(bx, by, tw, 20, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#e6f0ff';
          ctx.fillText(msg, bx + tw / 2, by + 13.5);
        }
      });

      // Door marker (agents spawn here and walk to desks)
      ctx.fillStyle = '#17325a';
      ctx.fillRect(0, H * 0.74, 12, 54);
      ctx.fillStyle = acc;
      ctx.fillRect(10, H * 0.74 + 22, 2, 10);

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="w-full h-full block rounded-[10px]" aria-label="Pixel Art AI Office View" />;
}
