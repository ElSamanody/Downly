function Input({
  value,
  onChange,
  placeholder,
  ariaLabel,
  disabled = false,
  type = "text",
  onClear,
}) {
  return (
    <div className="input-wrapper">
      <input
        type={type}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        aria-label={ariaLabel || placeholder}
        disabled={disabled}
      />

      {value && onClear && (
        <button
          type="button"
          className="clear-button"
          onClick={onClear}
          aria-label="Clear input"
        >
          ×
        </button>
      )}
    </div>
  );
}

export default Input;
