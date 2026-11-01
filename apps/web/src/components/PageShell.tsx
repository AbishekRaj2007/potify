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
    <article className="-mx-4 -mt-16 md:-mx-6">
      <header
        className="flex flex-wrap items-end gap-6 px-4 pt-24 pb-6 md:px-6"
        style={{
          background: `linear-gradient(180deg, color-mix(in srgb, ${tint} 65%, #121212) 0%, color-mix(in srgb, ${tint} 35%, #121212) 100%)`,
        }}
      >
        <span
          aria-hidden
          className="grid h-[148px] w-[148px] shrink-0 place-items-center rounded shadow-2xl shadow-black/50 md:h-[192px] md:w-[192px]"
          style={{
            background: `linear-gradient(135deg, ${tint}, color-mix(in srgb, ${tint} 55%, #ffffff))`,
          }}
        >
          <Icon className="h-16 w-16 text-white md:h-20 md:w-20" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-bold">{kind}</p>
          <h1 className="my-2 text-4xl leading-tight font-extrabold tracking-tight [overflow-wrap:anywhere] md:text-6xl">
            {title}
          </h1>
          {meta ? <p className="text-sm text-white/80">{meta}</p> : null}
        </div>
      </header>
      <div
        className="px-4 py-6 md:px-6"
        style={{
          background: `linear-gradient(180deg, color-mix(in srgb, ${tint} 35%, #121212) 0%, transparent 240px)`,
        }}
      >
        {children}
      </div>
    </article>
  );
}
