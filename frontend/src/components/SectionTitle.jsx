function SectionTitle({ label, title, subtitle }) {
  return (
    <div className="section-heading">
      {label && <span className="section-label">{label}</span>}
      <h2>{title}</h2>
      {subtitle && <p className="section-subtitle">{subtitle}</p>}
    </div>
  );
}

export default SectionTitle;
