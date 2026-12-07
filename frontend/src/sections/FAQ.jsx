import SectionTitle from "../components/SectionTitle";
import FAQItem from "../components/FAQItem";

function FAQ({ t }) {
  return (
    <section className="faq-section" id="faq">
      <SectionTitle title={t.faqTitle} subtitle={t.faqDescription} />

      <div className="faq-list">
        {t.faqEntries.map((entry) => (
          <FAQItem
            key={entry.question}
            question={entry.question}
            answer={entry.answer}
          />
        ))}
      </div>
    </section>
  );
}

export default FAQ;
