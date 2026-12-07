function StepItem({ number, title, description }) {
  return (
    <article className="step-item">
      <span className="step-number" dir="ltr">
        {number}
      </span>
      <h3>{title}</h3>
      <p>{description}</p>
    </article>
  );
}

export default StepItem;
