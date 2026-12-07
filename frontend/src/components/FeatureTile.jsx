function FeatureTile({
  variant,
  label,
  description,
  decoration,
  children,
}) {
  return (
    <article className={`feature-tile feature-tile--${variant}`}>
      <span className="feature-tile-label">{label}</span>
      <div className="feature-tile-content">{children}</div>
      {description && <p className="feature-tile-description">{description}</p>}
      {decoration}
    </article>
  );
}

export default FeatureTile;
