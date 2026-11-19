import Card from "../components/Card";
import SectionTitle from "../components/SectionTitle";

function HowItWork({ t }) {
  const steps = [
    {
      number: "01",
      icon: "🔗",
      title: t.step1,
      description: "Find and copy the video link.",
    },
    {
      number: "02",
      icon: "📋",
      title: t.step2,
      description: "Paste the link into Downly.",
    },
    {
      number: "03",
      icon: "⬇",
      title: t.step3,
      description: "Check the available options.",
    },
  ];

  return (
    <section className="how-section">
      <SectionTitle label={t.sectionLabel} title={t.supported} />

      <div className="steps">
        {steps.map((step) => (
          <Card
            key={step.number}
            className="step-card"
            number={step.number}
            icon={step.icon}
            title={step.title}
            description={step.description}
            variant="step"
          />
        ))}
      </div>
    </section>
  );
}

export default HowItWork;
