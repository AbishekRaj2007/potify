/** Building blocks shared by the publish page's sections. */

export type Say = (key: string, ok: boolean, text: string) => void;
export type Messages = Record<string, { ok: boolean; text: string } | null>;

export const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="glass space-y-3 rounded-[22px] p-5">
    <h2 className="text-xl font-bold tracking-tight">{title}</h2>
    {children}
  </section>
);

export const Msg = ({ m }: { m: { ok: boolean; text: string } | null }) =>
  m ? (
    <p role={m.ok ? 'status' : 'alert'} className={`text-sm ${m.ok ? 'text-good' : 'text-bad'}`}>
      {m.text}
    </p>
  ) : null;
