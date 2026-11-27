function FormatIcon({ mode }) {
  if (mode === "video") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
        aria-hidden="true"
      >
        <rect x="3" y="5" width="13" height="14" rx="2" />
        <path d="m16 10 5-3v10l-5-3" />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden="true"
    >
      <path d="M14 4v11.2a3.1 3.1 0 1 1-2-2.9V7l8-2v9.2a3.1 3.1 0 1 1-2-2.9V5.5" />
      <path d="m12 7.8 8-2" />
    </svg>
  );
}

function OutputSelector({
  mode,
  onModeChange,
  options,
  selectedFormatKey,
  onFormatChange,
  labels,
  disabled = false,
}) {
  const modes = [
    { value: "video", label: labels.video },
    { value: "audio", label: labels.audio },
  ];

  return (
    <fieldset className="output-selector" disabled={disabled}>
      <legend>{labels.label}</legend>
      <div className="output-mode-options" role="radiogroup" aria-label={labels.modeLabel}>
        {modes.map((item) => (
          <label className="output-mode-option" key={item.value}>
            <input
              type="radio"
              name="downly-output-mode"
              value={item.value}
              checked={mode === item.value}
              onChange={() => onModeChange(item.value)}
            />
            <span>{item.label}</span>
          </label>
        ))}
      </div>

      <div className="output-options" role="radiogroup" aria-label={labels.formatLabel}>
        {options.map((option) => (
          <label
            className="output-option"
            data-format={mode}
            key={option.formatKey}
          >
            <input
              type="radio"
              name="downly-output-format"
              value={option.formatKey}
              checked={selectedFormatKey === option.formatKey}
              onChange={() => onFormatChange(option.formatKey)}
            />
            <span className="output-option-icon">
              <FormatIcon mode={mode} />
            </span>
            <span className="output-option-label">{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default OutputSelector;
