import type { AnalysisResponse, Attribution, CodedMessage } from "@/lib/api/types";

export function Warnings({ warnings }: { warnings: CodedMessage[] }) {
  if (warnings.length === 0) return null;
  return (
    <section className="panel panel-warning" aria-label="Warnings" role="status">
      <ul className="space-y-1 text-sm">
        {warnings.map((warning) => (
          <li key={warning.code}>{warning.message}</li>
        ))}
      </ul>
    </section>
  );
}

function SafeLink({ item }: { item: Attribution }) {
  if (!/^https?:\/\//i.test(item.url)) return <>{item.name}</>;
  return (
    <a className="link" href={item.url} target="_blank" rel="noreferrer">
      {item.name}
    </a>
  );
}

/** Every disclosure the backend sends, in full, plus the data credits. */
export function Disclosures({ data }: { data: AnalysisResponse }) {
  return (
    <footer className="mt-4 space-y-2 border-t-2 border-ink pt-3">
      <h2 className="section-heading">Important limitations</h2>
      <ul className="list-disc space-y-1 pl-4 text-sm">
        {data.disclosures.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      <h2 className="section-heading">Data sources</h2>
      <ul className="space-y-0.5 text-sm">
        {data.attribution.map((item) => (
          <li key={item.name}>
            <SafeLink item={item} />
          </li>
        ))}
      </ul>
      <p className="text-xs text-ink-soft">
        Open-Meteo data is licensed under{" "}
        <a
          className="link"
          href="https://creativecommons.org/licenses/by/4.0/"
          target="_blank"
          rel="noreferrer"
        >
          CC BY 4.0
        </a>
        . Risk levels are Spotter&rsquo;s own calculation from this data.
      </p>
    </footer>
  );
}
