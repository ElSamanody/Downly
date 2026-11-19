function Card({
  className = "",
  number,
  icon,
  iconClassName,
  title,
  description,
  variant = "step",
}) {
  const resolvedIconClassName =
    iconClassName || (variant === "feature" ? "feature-card-icon" : "step-icon");

  return (
    <article className={className}>
      {number && <span className="step-number">{number}</span>}

      {icon && <div className={resolvedIconClassName}>{icon}</div>}

      <div className="card-content">
        {title && <h3>{title}</h3>}
        {description && <p>{description}</p>}
      </div>
    </article>
  );
}

export default Card;
