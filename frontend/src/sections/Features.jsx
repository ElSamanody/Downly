import Card from "../components/Card";
import SectionTitle from "../components/SectionTitle";

function Features({ t }) {
  const features = [
    {
      icon: "✓",
      title: t.secure,
      description: "Download only content you are authorized to access.",
    },
    {
      icon: "⚡",
      title: t.fast,
      description: "A simple and straightforward experience.",
    },
    {
      icon: "🔒",
      title: t.private,
      description: "No account is required to use Downly.",
    },
  ];

  return (
    <section className="features-section" id="about">
      <SectionTitle title={t.about} />

      <div className="features-grid">
        {features.map((feature, index) => (
          <Card
            key={index}
            className="feature-card"
            icon={feature.icon}
            title={feature.title}
            description={feature.description}
          />
        ))}
      </div>
    </section>
  );
}

export default Features;
