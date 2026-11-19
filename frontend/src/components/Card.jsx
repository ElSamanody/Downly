function Card({
  className = "",
  number,
  icon,
  iconClassName = "step-icon",
  title,
  description,
}) {
  return (
    <article className={className}>
      {number && <span className="step-number">{number}</span>}

      {icon && <div className={iconClassName}>{icon}</div>}

      <div className="card-content">
        {title && <h3>{title}</h3>}
        {description && <p>{description}</p>}
      </div>
    </article>
  );
}

export default Card;
