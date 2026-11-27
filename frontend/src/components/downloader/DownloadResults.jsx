function DownloadResults({ outputs, labels }) {
  const options = [
    { format: "original", label: labels.original },
    { format: "mp3", label: labels.mp3 },
    { format: "video", label: labels.video },
    { format: "audio", label: labels.audio },
    { format: "selected", label: labels.selected },
  ];

  const readyOutputs = options.filter(({ format }) => {
    const output = outputs?.[format];
    return (
      output?.status === "ready" &&
      typeof output.downloadUrl === "string" &&
      output.downloadUrl.length > 0
    );
  });

  if (readyOutputs.length === 0) {
    return null;
  }

  return (
    <section className="download-results" aria-label={labels.title}>
      <h2>{labels.title}</h2>
      <div className="download-result-list">
        {readyOutputs.map(({ format, label }) => (
          <a
            className="download-result-link"
            key={format}
            href={outputs[format].downloadUrl}
            download
          >
            {label}
          </a>
        ))}
      </div>
    </section>
  );
}

export default DownloadResults;
