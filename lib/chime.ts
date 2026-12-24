let chimeContext: AudioContext | null = null;

/**
 * نغمة رسالة جديدة — مولّدة برمجيًا لا ملف صوت يُحمّل.
 *
 * المتصفحات تمنع الصوت قبل أول تفاعل، فالنغمة تصمت إن لم يلمس المستخدم الشاشة
 * بعد — سلوكٌ مقبول: من فتح البرنامج وشاشته مغمضة لن يسمع، ومن يعمل عليه
 * يسمع كل وارد. نغمتان قصيرتان صاعدتان تميّزان الرسالة عن نغمة نداء الصالة.
 */
export function playNewMessageChime(): void {
  if (typeof window === "undefined") return;
  try {
    const Ctor = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!chimeContext || chimeContext.state === "closed") {
      chimeContext = new Ctor();
    }
    if (chimeContext.state === "suspended") {
      void chimeContext.resume();
    }
    const now = chimeContext.currentTime;
    [0, 0.18].forEach((offset, index) => {
      const oscillator = chimeContext!.createOscillator();
      const gain = chimeContext!.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = index === 0 ? 784 : 1046;
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.2, now + offset + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.18);
      oscillator.connect(gain).connect(chimeContext!.destination);
      oscillator.start(now + offset);
      oscillator.stop(now + offset + 0.2);
    });
  } catch {
    // متصفح بلا صوت أو سياق مرفوض: الإشعار البصري (الشارة) يبقى.
  }
}

/**
 * نغمة الرسالة العاجلة — ثلاث دقّات عالية متلاحقة تُعاد مرتين.
 *
 * عاجلة المريض ليست رسالة تنتظر دورها في الشارة: ألمٌ يزداد أو نزيفٌ بدأ،
 * والفرق بين نغمة النقر ونغمة الاستغاثة هو الفرق بين «عندك رسالة» و
 * «افتح الرسائل الآن». الدقّات أعلى درجةً وأطول عمرًا، والسياق واحد مع نغمة
 * الرسالة العادية فلا يُبنى سياق صوتي ثانٍ ولا يُحمّل ملف.
 */
export function playUrgentChime(): void {
  if (typeof window === "undefined") return;
  try {
    const Ctor = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!chimeContext || chimeContext.state === "closed") {
      chimeContext = new Ctor();
    }
    if (chimeContext.state === "suspended") {
      void chimeContext.resume();
    }
    const now = chimeContext.currentTime;
    const bursts = [0, 0.42];
    bursts.forEach((burst) => {
      [0, 0.12, 0.24].forEach((step, index) => {
        const offset = burst + step;
        const oscillator = chimeContext!.createOscillator();
        const gain = chimeContext!.createGain();
        oscillator.type = "triangle";
        oscillator.frequency.value = [988, 1245, 1568][index] ?? 988;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.28, now + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.14);
        oscillator.connect(gain).connect(chimeContext!.destination);
        oscillator.start(now + offset);
        oscillator.stop(now + offset + 0.16);
      });
    });
  } catch {
    // البانر الأحمر يبقى شاهدًا ولو صمت المتصفح.
  }
}
