/** Required next to any place Open-Meteo data is displayed (CC BY 4.0). */
export function OpenMeteoCredit() {
  return (
    <p className="text-xs text-ink-soft">
      <a className="link" href="https://open-meteo.com/" target="_blank" rel="noreferrer">
        Weather data by Open-Meteo.com
      </a>{" "}
      (
      <a
        className="link"
        href="https://creativecommons.org/licenses/by/4.0/"
        target="_blank"
        rel="noreferrer"
      >
        CC BY 4.0
      </a>
      ). Risk levels are Spotter&rsquo;s own calculation from this data.
    </p>
  );
}
