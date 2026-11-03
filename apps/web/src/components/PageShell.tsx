import type { ComponentType, ReactNode, SVGProps } from 'react';

/**
 * A "playlist style" page: a header tinted with one colour, a big icon tile, a small kind label, a huge title and a
 * one-line description, running up behind the top bar; the page content sits below it.
 */
export function PageShell({
  kind,
  title,
  meta,
  tint,
  Icon,
  children,
}: {
  kind: string;
  title: string;
  meta?: ReactNode;
  tint: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  children: ReactNode;
}) {
  return (
    <article>
      <header className="relative flex flex-wrap items-end gap-6 pt-2 pb-6">
        {/* a soft glow of the page colour behind the artwork: the glass elsewhere picks it up */}
        <span
          aria-hidden
          className="pointer-events-none absolute -top-24 -left-16 h-72 w-72 rounded-full opacity-40 blur-3xl"
          style={{ background: tint }}
        />
        <span
          aria-hidden
          className="relative grid h-[148px] w-[148px] shrink-0 place-items-center rounded-[24px] shadow-2xl shadow-black/30 md:h-[200px] md:w-[200px]"
          style={{
            background: `linear-gradient(135deg, ${tint}, color-mix(in srgb, ${tint} 55%, #ffffff))`,
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.4)',
          }}
        >
          <Icon className="h-16 w-16 text-white md:h-20 md:w-20" />
        </span>
        <div className="relative min-w-0">
          <p className="text-accent text-sm font-semibold">{kind}</p>
          <h1 className="my-1 text-4xl leading-tight font-bold tracking-tight [overflow-wrap:anywhere] md:text-5xl">
            {title}
          </h1>
          {meta ? <p className="text-muted text-sm">{meta}</p> : null}
        </div>
      </header>
      <div className="py-4">{children}</div>
    </article>
  );
}
