import { useState } from "react";
import "./App.css";

import Navbar from "./components/Navbar";
import Hero from "./sections/Hero";
import Features from "./sections/Features";
import HowItWork from "./sections/HowItWork";
import FAQ from "./sections/FAQ";
import Footer from "./components/Footer";

function App() {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState("");
  const [platform, setPlatform] = useState("");
  const [theme, setTheme] = useState("dark");
  const [language, setLanguage] = useState("en");

  const isArabic = language === "ar";

  const content = {
    en: {
      home: "Home",
      about: "About",
      faq: "FAQ",

      heroBadge: "Your video downloader",
      heroTitle: "Download videos",
      heroTitleHighlight: "the easy way.",
      subtitle:
        "One link is all you need. Paste your video URL and let Downly handle the rest.",

      placeholder: "Paste your video link here...",
      analyze: "Analyze Video",
      analyzing: "Analyzing...",

      secure: "Free to use",
      fast: "Simple and fast",
      private: "No account required",

      supported: "How it works",
      sectionLabel: "SIMPLE PROCESS",

      step1: "Copy the video URL",
      step2: "Paste it into Downly",
      step3: "Check available download options",

      faqTitle: "Downly FAQ",
      faqDescription:
        "Downly is being built to support authorized video downloads from multiple sources. Not every website supports external downloading.",

      note: "Only videos you own or are authorized to download.",

      invalid: "Please enter a valid HTTP or HTTPS URL.",
      valid: "Platform detected: ",
      unknown: "URL is valid, but this source is not supported yet.",
      serverError: "Could not connect to Downly server. Please try again.",
      error: "Something went wrong. Please try again.",

      footer: "Made for a simpler video experience.",
    },

    ar: {
      home: "الرئيسية",
      about: "عن الموقع",
      faq: "الأسئلة الشائعة",

      heroBadge: "موقعك لتحميل الفيديوهات",
      heroTitle: "حمّل الفيديوهات",
      heroTitleHighlight: "بكل بساطة.",
      subtitle:
        "كل ما تحتاجه هو رابط الفيديو. ضعه هنا ودع Downly يتولى الباقي.",

      placeholder: "ضع رابط الفيديو هنا...",
      analyze: "تحليل الفيديو",
      analyzing: "جاري التحليل...",

      secure: "مجاني للاستخدام",
      fast: "بسيط وسريع",
      private: "لا يحتاج إلى حساب",

      supported: "كيف يعمل الموقع؟",
      sectionLabel: "خطوات بسيطة",

      step1: "انسخ رابط الفيديو",
      step2: "ضع الرابط في Downly",
      step3: "تحقق من خيارات التنزيل المتاحة",

      faqTitle: "الأسئلة الشائعة",
      faqDescription:
        "يتم تطوير Downly لدعم تنزيل الفيديوهات المصرح بها من مصادر متعددة. بعض المواقع لا تسمح بالتنزيل الخارجي.",

      note: "استخدم فقط الفيديوهات التي تملكها أو تملك تصريحًا بتنزيلها.",

      invalid: "من فضلك أدخل رابطًا صحيحًا يبدأ بـ HTTP أو HTTPS.",
      valid: "تم التعرف على المنصة: ",
      unknown: "الرابط صحيح، لكن المنصة غير مدعومة حاليًا.",
      serverError: "تعذر الاتصال بسيرفر Downly. حاول مرة أخرى.",
      error: "حدث خطأ غير متوقع. حاول مرة أخرى.",

      footer: "تجربة أبسط للتعامل مع الفيديوهات.",
    },
  };

  const t = content[language];

  async function handleAnalyze(event) {
    event.preventDefault();

    setStatus("");
    setPlatform("");

    const trimmedUrl = url.trim();

    if (!trimmedUrl) {
      setStatus("invalid");
      return;
    }

    setStatus("loading");

    try {
      const response = await fetch("http://localhost:5000/api/analyze", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          url: trimmedUrl,
        }),
      });

      const data = await response.json();

      if (response.status === 400 && data.valid === false) {
        setStatus("invalid");
        return;
      }

      if (!response.ok) {
        setStatus("error");
        return;
      }

      if (data.platform) {
        setPlatform(data.platform);
        setStatus("valid");
      } else {
        setStatus("unknown");
      }
    } catch (error) {
      console.error("Analyze request failed:", error);
      setStatus("serverError");
    }
  }

  return (
    <div className={`app ${theme}`} dir={isArabic ? "rtl" : "ltr"}>
      <Navbar
        t={t}
        language={language}
        setLanguage={setLanguage}
        theme={theme}
        setTheme={setTheme}
        isArabic={isArabic}
      />

      <main>
        <Hero
          t={t}
          isArabic={isArabic}
          url={url}
          setUrl={setUrl}
          status={status}
          platform={platform}
          onAnalyze={handleAnalyze}
          setStatus={setStatus}
          setPlatform={setPlatform}
        />

        <Features t={t} />

        <HowItWork t={t} />

        <FAQ t={t} />
      </main>

      <Footer t={t} />
    </div>
  );
}

export default App;
