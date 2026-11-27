import { useState } from "react";
import "./App.css";

import Navbar from "./components/Navbar";
import Hero from "./sections/Hero";
import Features from "./sections/Features";
import HowItWork from "./sections/HowItWork";
import FAQ from "./sections/FAQ";
import Footer from "./components/Footer";
import { useMediaAnalysis } from "./hooks/useMediaAnalysis";
import { useMediaJob } from "./hooks/useMediaJob";

function App() {
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState("video");
  const [selectedFormatKey, setSelectedFormatKey] = useState("");
  const [theme, setTheme] = useState("dark");
  const [language, setLanguage] = useState("en");
  const {
    analysis,
    status: analysisStatus,
    error: analysisError,
    analyze,
    reset: clearAnalysis,
  } = useMediaAnalysis();
  const {
    job,
    status,
    stage,
    progress,
    error,
    isSubmitting,
    isPolling,
    isPollingStopped,
    startJob,
    reset,
  } = useMediaJob();

  const isArabic = language === "ar";

  function resetAnalysis() {
    clearAnalysis();
    setSelectedFormatKey("");
  }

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
      analyze: "Analyze video",
      analyzing: "Analyzing...",
      analysisLoading: "Analyzing video and available formats...",
      analysisFailure: "Video analysis failed. Please try again.",
      analysisUnavailable:
        "Analysis and downloads are disabled until secure outbound restrictions are configured.",
      modeLabel: "Output type",
      video: "Video",
      audio: "Audio",
      formatLabel: "Available formats",
      noFormats: "No supported options are available for this mode.",
      duration: "Duration",
      download: "Start Download",
      downloading: "Starting...",
      downloadSelected: "Download selected file",
      outputLabel: "Choose video or audio",
      original: "Original",
      mp3: "MP3",
      processingTitle: "Processing",
      processingStatus: "Current status",
      queued: "Queued",
      downloadingStatus: "Downloading",
      probing: "Probing",
      converting: "Converting",
      validating: "Validating output",
      cancelling: "Cancelling",
      cancelled: "Cancelled",
      completed: "Completed",
      failed: "Failed",
      downloadResults: "Download results",
      downloadOriginal: "Download original",
      downloadMp3: "Download MP3",
      downloadVideo: "Download video",
      downloadAudio: "Download audio",
      noUrl: "Enter a video URL.",
      noOutputs: "Select at least one output format.",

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
      analyzing: "جارٍ التحليل...",
      analysisLoading: "جارٍ تحليل الفيديو والصيغ المتاحة...",
      analysisFailure: "تعذر تحليل الفيديو. حاول مرة أخرى.",
      analysisUnavailable:
        "التحليل والتنزيل متوقفان حتى إعداد قيود آمنة على الاتصالات الخارجية.",
      modeLabel: "نوع التنزيل",
      video: "فيديو",
      audio: "صوت",
      formatLabel: "الصيغ المتاحة",
      noFormats: "لا توجد خيارات مدعومة لهذا الوضع.",
      duration: "المدة",
      download: "ابدأ التنزيل",
      downloading: "جارٍ البدء...",
      downloadSelected: "تنزيل الملف المحدد",
      outputLabel: "اختر الفيديو أو الصوت",
      original: "الصيغة الأصلية",
      mp3: "MP3",
      processingTitle: "قيد المعالجة",
      processingStatus: "الحالة الحالية",
      queued: "في الانتظار",
      downloadingStatus: "جارٍ التنزيل",
      probing: "جارٍ فحص الوسائط",
      converting: "جارٍ التحويل",
      validating: "جارٍ التحقق من الملف",
      cancelling: "جارٍ الإلغاء",
      cancelled: "تم الإلغاء",
      completed: "اكتمل",
      failed: "فشل",
      downloadResults: "نتائج التنزيل",
      downloadOriginal: "تنزيل النسخة الأصلية",
      downloadMp3: "تنزيل MP3",
      downloadVideo: "تنزيل الفيديو",
      downloadAudio: "تنزيل الصوت",
      noUrl: "أدخل رابط الفيديو.",
      noOutputs: "اختر صيغة تنزيل واحدة على الأقل.",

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

  return (
    <div className={`app ${theme}`} dir={isArabic ? "rtl" : "ltr"}>
      <Navbar
        t={t}
        setLanguage={setLanguage}
        theme={theme}
        setTheme={setTheme}
        isArabic={isArabic}
      />

      <main>
        <Hero
          t={t}
          url={url}
          setUrl={setUrl}
          analysis={analysis}
          analysisStatus={analysisStatus}
          analysisError={analysisError}
          analyze={analyze}
          resetAnalysis={resetAnalysis}
          mode={mode}
          setMode={setMode}
          selectedFormatKey={selectedFormatKey}
          setSelectedFormatKey={setSelectedFormatKey}
          job={job}
          status={status}
          stage={stage}
          progress={progress}
          error={error}
          isSubmitting={isSubmitting}
          isPolling={isPolling}
          isPollingStopped={isPollingStopped}
          startJob={startJob}
          reset={reset}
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
