import { useEffect, useState } from "react";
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
    jobsById,
    submissionsByKey,
    startJob,
    cancelJob,
  } = useMediaJob();

  const isArabic = language === "ar";

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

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
        "Download public videos from YouTube, TikTok, Instagram, Facebook, and X. Paste a link and let Downly handle the rest.",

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
      processing: "Processing",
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
      jobsTitle: "Your downloads",
      jobLabel: "Download job",
      output: "Output",
      mp4: "MP4 video",
      cancelJob: "Cancel job",
      pollWarning: "Status update delayed",
      jobStartError: "Could not start this download.",
      noUrl: "Enter a video URL.",
      noOutputs: "Select at least one output format.",

      secure: "Free to use",
      fast: "Simple and fast",
      private: "No account required",

      supported: "How it works",
      navHowItWorks: "How it works",
      sectionLabel: "SIMPLE PROCESS",

      step1: "Copy the video URL",
      step2: "Paste it into Downly",
      step3: "Check available download options",
      stepDescription1: "Find and copy the link to a public video.",
      stepDescription2: "Paste the link into Downly to analyze it.",
      stepDescription3: "Choose an available format and start downloading.",

      tileFormatLabel: "OUTPUT",
      tileFormatDescription: "Pick the quality that fits your device.",
      tilePlatformsLabel: "WORKS WITH",
      tileNoAccountLabel: "NO ACCOUNT",
      tileNoAccountText: "Nothing to install. Nothing to sign up for.",
      platforms: ["YouTube", "TikTok", "Instagram", "Facebook", "X"],

      faqTitle: "Downly FAQ",
      faqDescription:
        "Downly supports public videos from YouTube, TikTok, Instagram, Facebook, and X when they are accessible without login or other restrictions. Availability varies by post.",
      faqEntries: [
        {
          question: "Which platforms does Downly support?",
          answer:
            "Downly supports accessible public videos from YouTube, TikTok, Instagram, Facebook, and X. Availability varies by post.",
        },
        {
          question: "Do I need an account?",
          answer: "No. Downly does not require an account or installation.",
        },
        {
          question: "How do I download a video?",
          answer:
            "Paste a public video link, analyze it, choose an available format, and start the download.",
        },
      ],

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
        "نزّل الفيديوهات العامة من YouTube وTikTok وInstagram وFacebook وX. ضع الرابط هنا ودع Downly يتولى الباقي.",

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
      processing: "جارٍ المعالجة",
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
      jobsTitle: "التنزيلات",
      jobLabel: "مهمة تنزيل",
      output: "الصيغة",
      mp4: "فيديو MP4",
      cancelJob: "إلغاء المهمة",
      pollWarning: "تأخر تحديث الحالة",
      jobStartError: "تعذر بدء هذا التنزيل.",
      noUrl: "أدخل رابط الفيديو.",
      noOutputs: "اختر صيغة تنزيل واحدة على الأقل.",

      secure: "مجاني للاستخدام",
      fast: "بسيط وسريع",
      private: "لا يحتاج إلى حساب",

      supported: "كيف يعمل الموقع؟",
      navHowItWorks: "كيف يعمل",
      sectionLabel: "خطوات بسيطة",

      step1: "انسخ رابط الفيديو",
      step2: "ضع الرابط في Downly",
      step3: "تحقق من خيارات التنزيل المتاحة",
      stepDescription1: "ابحث عن رابط فيديو عام وانسخه.",
      stepDescription2: "ضع الرابط في Downly لتحليله.",
      stepDescription3: "اختر صيغة متاحة وابدأ التنزيل.",

      tileFormatLabel: "الصيغة",
      tileFormatDescription: "اختر الجودة المناسبة لجهازك.",
      tilePlatformsLabel: "يعمل مع",
      tileNoAccountLabel: "بدون حساب",
      tileNoAccountText: "لا تثبيت ولا تسجيل. الصق الرابط وابدأ.",
      platforms: ["يوتيوب", "تيك توك", "إنستجرام", "فيسبوك", "X"],

      faqTitle: "الأسئلة الشائعة",
      faqDescription:
        "يدعم Downly الفيديوهات العامة من YouTube وTikTok وInstagram وFacebook وX عندما تكون متاحة دون تسجيل دخول أو قيود أخرى. يختلف توفر المحتوى حسب المنشور.",
      faqEntries: [
        {
          question: "ما المنصات التي يدعمها Downly؟",
          answer:
            "يدعم Downly الفيديوهات العامة المتاحة من YouTube وTikTok وInstagram وFacebook وX. يختلف توفر المحتوى حسب المنشور.",
        },
        {
          question: "هل أحتاج إلى حساب؟",
          answer: "لا، لا يتطلب Downly إنشاء حساب أو تثبيت تطبيق.",
        },
        {
          question: "كيف أنزّل فيديو؟",
          answer:
            "ضع رابط فيديو عام، وحلّله، واختر صيغة متاحة، ثم ابدأ التنزيل.",
        },
      ],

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
          jobs={Object.values(jobsById)}
          submissionsByKey={submissionsByKey}
          startJob={startJob}
          cancelJob={cancelJob}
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
