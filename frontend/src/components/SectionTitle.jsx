function SectionTitle({ label, title }) {
  return (
    <div className="section-heading">
      {label && <span className="section-label">{label}</span>}
      <h2>{title}</h2>
    </div>
  );
}

export default SectionTitle;
