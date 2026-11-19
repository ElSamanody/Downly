import SectionTitle from "../components/SectionTitle";

function FAQ({ t }) {
  return (
    <section className="faq-section" id="faq">
      <SectionTitle title={t.faqTitle} />

      <p>{t.faqDescription}</p>
    </section>
  );
}

export default FAQ;
