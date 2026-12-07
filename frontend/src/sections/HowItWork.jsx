import SectionTitle from "../components/SectionTitle";
import StepItem from "../components/StepItem";

function HowItWork({ t }) {
  const steps = [
    {
      number: "01",
      title: t.step1,
      description: t.stepDescription1,
    },
    {
      number: "02",
      title: t.step2,
      description: t.stepDescription2,
    },
    {
      number: "03",
      title: t.step3,
      description: t.stepDescription3,
    },
  ];

  return (
    <section className="how-section" id="how-it-works">
      <SectionTitle title={t.supported} />

      <div className="steps">
        {steps.map((step) => (
          <StepItem
            key={step.number}
            number={step.number}
            title={step.title}
            description={step.description}
          />
        ))}
      </div>
    </section>
  );
}

export default HowItWork;
