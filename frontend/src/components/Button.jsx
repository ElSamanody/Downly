function Button({
  children,
  type = "button",
  className = "",
  disabled = false,
  onClick,
  variant = "default",
  size = "md",
  loading = false,
  ...props
}) {
  return (
    <button
      {...props}
      type={type}
      className={`ui-button ui-button--${variant} ui-button--${size} ${className}`.trim()}
      disabled={disabled || loading}
      onClick={onClick}
      aria-busy={loading || undefined}
    >
      {children}
    </button>
  );
}

export default Button;
