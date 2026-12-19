// Token Ferret desktop companion for Windows: a transparent, frameless, click-through window that
// walks the original full-resolution ferret onto the screen while a report is generated, shows the
// result (!! or ??) with a small speech bubble, then walks away and exits.
//
// Built on first use by companion.mjs with the C# compiler that ships with Windows (.NET Framework 4,
// C# 5), so nothing is downloaded. Drawn with a per-pixel-alpha layered window (UpdateLayeredWindow):
// every frame is rendered once at start-up into a ready bitmap, and the window is only updated when the
// frame, position or opacity changes. While a result card is showing, clicks on the card or the ferret
// are taken (a click opens the card's link, or just sends the ferret away); everywhere else, and at all
// other times, clicks go straight through. (A WPF version of this window used about 95 MB and 13% of a core
// while walking, because WPF redraws transparent windows in software; this one is far lighter.)
//
// One process at a time (a named mutex); a second launch exits at once and the running ferret picks up
// the new request from the control file. It never takes focus (WS_EX_NOACTIVATE), lets clicks through
// (WS_EX_TRANSPARENT), has no taskbar or Alt+Tab entry (WS_EX_TOOLWINDOW) and exits when it is done.
//
// Control file (written atomically by companion.mjs), key=value lines:
//   seq=<n>            increases with every request
//   state=searching|success|error|cancel
//   summary=<text>     shown in the bubble on success or error
//   pid=<n>            the requesting process: if it ends before a result, the ferret leaves
// A result can carry a summary card instead of a one-line bubble:
//   title=<text>       the card's heading
//   bar1=, bar2=       <percent used 0-100>|<label>|<right-hand text>, drawn as coloured bars
//   line1=..line4=     short lines under the bars
//   link=<url>         makes the card and ferret clickable: a click opens it (http on 127.0.0.1 or
//                      localhost only; anything else is ignored)
//   action=<text>      the button drawn at the bottom of a clickable card, e.g. "Click here"
//   hold=<ms>          how long the result stays (a click ends it sooner)
// The companion writes ack.txt (the last seq it applied) next to it.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace TokenFerret
{
    public static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            Native.SetProcessDPIAware();
            Options options = Options.Parse(args);
            if (options.Snapshot.Length > 0)
            {
                using (FerretWindow w = new FerretWindow(options)) w.SaveSnapshot();
                return 0;
            }
            bool created;
            using (Mutex mutex = new Mutex(true, "Local\\TokenFerretCompanion", out created))
            {
                if (!created) return 0; // a ferret is already out; it reads the same control file
                Application.Run(new FerretWindow(options));
                mutex.ReleaseMutex();
            }
            return 0;
        }
    }

    public sealed class Options
    {
        public string Assets = "";
        public string Control = "";
        public double Scale = 1.0;
        public string Position = "corner";   // corner | beside-terminal
        public double Margin = 12;
        public int HoldMs = 3000;            // how long the result stays before the ferret leaves
        public int MaxMs = 120000;           // give up waiting for a result after this long
        public int ParentPid = 0;            // leave if this process ends without a result
        public string Motion = "auto";       // auto | reduced | full
        public double Speed = 150;           // walking speed, in 96-dpi pixels per second
        public Dictionary<string, int[]> Timing = new Dictionary<string, int[]>();
        public string Log = "";
        public string Snapshot = "";         // render the control file's result to this PNG and exit (no window)

        public static Options Parse(string[] args)
        {
            Options o = new Options();
            o.Timing["idle"] = new[] { 240, 240 };
            o.Timing["searching"] = new[] { 120, 120 };
            o.Timing["success"] = new[] { 150, 900 };
            o.Timing["error"] = new[] { 220, 900 };
            CultureInfo inv = CultureInfo.InvariantCulture;
            for (int i = 0; i + 1 < args.Length; i += 2)
            {
                string k = args[i];
                string v = args[i + 1];
                if (k == "--assets") o.Assets = v;
                else if (k == "--control") o.Control = v;
                else if (k == "--scale") o.Scale = Math.Max(0.25, Math.Min(4, double.Parse(v, inv)));
                else if (k == "--position") o.Position = v;
                else if (k == "--margin") o.Margin = double.Parse(v, inv);
                else if (k == "--hold-ms") o.HoldMs = int.Parse(v, inv);
                else if (k == "--max-ms") o.MaxMs = int.Parse(v, inv);
                else if (k == "--parent-pid") o.ParentPid = int.Parse(v, inv);
                else if (k == "--motion") o.Motion = v;
                else if (k == "--speed") o.Speed = double.Parse(v, inv);
                else if (k == "--log") o.Log = v;
                else if (k == "--snapshot") o.Snapshot = v;
                else if (k == "--timing")
                {
                    // idle:240,searching:120,success:150:900,error:220:900 (per-frame ms[:last-frame ms])
                    foreach (string part in v.Split(','))
                    {
                        string[] f = part.Split(':');
                        if (f.Length < 2) continue;
                        int ms = int.Parse(f[1], inv);
                        o.Timing[f[0]] = new[] { ms, f.Length > 2 ? int.Parse(f[2], inv) : ms };
                    }
                }
            }
            return o;
        }
    }

    static class Native
    {
        public const int WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80, WS_EX_TOPMOST = 0x8, WS_EX_LAYERED = 0x80000, WS_EX_NOACTIVATE = 0x08000000;
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
        [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
        [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr dc);
        [DllImport("gdi32.dll")] public static extern int GetDeviceCaps(IntPtr dc, int index);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
        [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int index, int value);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
        [DllImport("user32.dll")] public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr dstDc, ref POINT dst, ref SIZE size, IntPtr srcDc, ref POINT src, int key, ref BLENDFUNCTION blend, int flags);
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; public POINT(int x, int y) { X = x; Y = y; } }
        [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int W, H; public SIZE(int w, int h) { W = w; H = h; } }
        [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLENDFUNCTION { public byte Op, Flags, Alpha, Format; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
        public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
    }

    enum Phase { Entering, Searching, Result, Leaving, Done }

    sealed class CardBar
    {
        public double Used;   // 0..1
        public string Label = "", Right = "";
    }

    sealed class Card
    {
        public string Title = "", Action = "";
        public readonly List<CardBar> Bars = new List<CardBar>();
        public readonly List<string> Lines = new List<string>();

        public string Key()
        {
            System.Text.StringBuilder b = new System.Text.StringBuilder(Title).Append('|').Append(Action);
            foreach (CardBar bar in Bars) b.Append('|').Append(bar.Used.ToString("0.000", CultureInfo.InvariantCulture)).Append(bar.Label).Append(bar.Right);
            foreach (string l in Lines) b.Append('|').Append(l);
            return b.ToString();
        }

        public static Card From(Dictionary<string, string> kv)
        {
            Card c = new Card();
            string v;
            if (kv.TryGetValue("title", out v)) c.Title = Clip(v, 70);
            if (kv.TryGetValue("action", out v)) c.Action = Clip(v, 40);
            for (int i = 1; i <= 2; i++)
            {
                if (!kv.TryGetValue("bar" + i, out v)) continue;
                string[] f = v.Split('|');
                double pct;
                if (f.Length < 2 || !double.TryParse(f[0], NumberStyles.Float, CultureInfo.InvariantCulture, out pct)) continue;
                CardBar bar = new CardBar();
                bar.Used = Math.Max(0, Math.Min(1, pct / 100));
                bar.Label = Clip(f[1], 40);
                bar.Right = f.Length > 2 ? Clip(f[2], 48) : "";
                c.Bars.Add(bar);
            }
            for (int i = 1; i <= 4; i++)
                if (kv.TryGetValue("line" + i, out v) && v.Trim().Length > 0) c.Lines.Add(Clip(v, 110));
            return c.Title.Length > 0 || c.Bars.Count > 0 || c.Lines.Count > 0 ? c : null;
        }

        static string Clip(string s, int max)
        {
            s = s.Trim();
            return s.Length <= max ? s : s.Substring(0, max - 1) + "\u2026";
        }
    }

    public sealed class FerretWindow : Form
    {
        readonly Options opt;
        readonly bool reduced;
        readonly IntPtr terminal;
        readonly double dpi;               // device pixels per 96-dpi pixel
        readonly int winW, winH, spriteW, spriteH, bubbleRoom, spriteX, cardW;
        // Ready bitmaps (premultiplied, the window's full size): per state, facing right and left.
        readonly Dictionary<string, List<IntPtr>> right = new Dictionary<string, List<IntPtr>>();
        readonly Dictionary<string, List<IntPtr>> left = new Dictionary<string, List<IntPtr>>();
        readonly Dictionary<string, List<Bitmap>> resultFrames = new Dictionary<string, List<Bitmap>>(); // for bubbles
        readonly Dictionary<string, IntPtr> withBubble = new Dictionary<string, IntPtr>();
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        readonly Stopwatch clock = Stopwatch.StartNew();

        long ticks;
        double lastTick, stateTime, phaseTime, sinceRequest, x, homeX, paceDir = -1, opacity = 1;
        int top, workRight;
        string anim = "searching", bubble = "", link = "";
        Card card;                         // a summary card instead of the one-line bubble
        int holdMs;                        // how long the current result stays
        bool clickable;                    // the card and ferret take clicks (only while a result shows)
        bool facingLeft = true;
        Phase phase = Phase.Entering;
        long appliedSeq = -1;
        string pendingResult;
        DateTime controlStamp = DateTime.MinValue;
        IntPtr shownBitmap = IntPtr.Zero;
        int shownX = int.MinValue;
        byte shownAlpha;

        public FerretWindow(Options options)
        {
            opt = options;
            terminal = Native.GetForegroundWindow(); // the terminal the person just typed in
            reduced = opt.Motion == "reduced" || (opt.Motion == "auto" && !SystemInformation.UIEffectsEnabled);
            IntPtr screen = Native.GetDC(IntPtr.Zero);
            dpi = Native.GetDeviceCaps(screen, 88 /* LOGPIXELSX */) / 96.0;
            Native.ReleaseDC(IntPtr.Zero, screen);

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Text = "Token Ferret";

            double s = opt.Scale * dpi;
            using (Bitmap probe = new Bitmap(Path.Combine(opt.Assets, "searching-0.png")))
            {
                spriteW = (int)Math.Round(probe.Width * s);
                spriteH = (int)Math.Round(probe.Height * s);
            }
            bubbleRoom = (int)Math.Round(230 * dpi); // room above the ferret for a summary card
            cardW = (int)Math.Round(300 * dpi);
            winW = Math.Max(spriteW, cardW + (int)Math.Round(8 * dpi));
            spriteX = winW - spriteW;              // the ferret stands at the window's right edge
            holdMs = opt.HoldMs;
            winH = spriteH + bubbleRoom;
            Size = new Size(winW, winH);
            foreach (string state in new[] { "idle", "searching", "success", "error" }) LoadState(state, s);
            PlaceOnScreen();
            timer.Interval = 33;
            timer.Tick += delegate { Tick(); };
            timer.Start();
            Log("started; reduced motion " + reduced + ", dpi x" + dpi + ", home " + homeX + "," + top);
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= Native.WS_EX_LAYERED | Native.WS_EX_TRANSPARENT | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE | Native.WS_EX_TOPMOST;
                return cp;
            }
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        void LoadState(string state, double s)
        {
            List<IntPtr> r = new List<IntPtr>();
            List<IntPtr> l = new List<IntPtr>();
            List<Bitmap> keep = new List<Bitmap>();
            bool result = state == "success" || state == "error";
            for (int n = 0; ; n++)
            {
                string file = Path.Combine(opt.Assets, state + "-" + n + ".png");
                if (!File.Exists(file)) break;
                using (Bitmap src = new Bitmap(file))
                {
                    Bitmap b = Compose(src, false);
                    r.Add(b.GetHbitmap(Color.FromArgb(0))); // premultiplied, ready for UpdateLayeredWindow
                    if (result) keep.Add(b); else b.Dispose();
                    if (state == "searching")
                        using (Bitmap m = Compose(src, true)) l.Add(m.GetHbitmap(Color.FromArgb(0)));
                }
            }
            if (r.Count == 0) throw new FileNotFoundException("No frames for " + state + " in " + opt.Assets);
            right[state] = r;
            left[state] = state == "searching" ? l : r;
            if (result) resultFrames[state] = keep;
        }

        // The sprite drawn at its scaled size at the bottom of a transparent window-sized bitmap.
        Bitmap Compose(Bitmap src, bool mirror)
        {
            Bitmap b = new Bitmap(winW, winH, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(b))
            {
                bool whole = Math.Abs(opt.Scale * dpi - Math.Round(opt.Scale * dpi)) < 0.01;
                g.InterpolationMode = whole ? InterpolationMode.NearestNeighbor : InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.Half;
                g.CompositingMode = CompositingMode.SourceCopy;
                Rectangle dst = mirror ? new Rectangle(spriteX + spriteW, bubbleRoom, -spriteW, spriteH) : new Rectangle(spriteX, bubbleRoom, spriteW, spriteH);
                g.DrawImage(src, dst, 0, 0, src.Width, src.Height, GraphicsUnit.Pixel);
            }
            return b;
        }

        // A result frame with the speech bubble drawn above the ferret's head; made once per frame and text.
        IntPtr BubbleFrame(int index)
        {
            string key = anim + index + "|" + bubble + "|" + (card == null ? "" : card.Key());
            IntPtr h;
            if (withBubble.TryGetValue(key, out h)) return h;
            using (Bitmap b = RenderResult(index)) h = b.GetHbitmap(Color.FromArgb(0));
            withBubble[key] = h;
            return h;
        }

        // A result frame with the card or the one-line bubble drawn on it.
        Bitmap RenderResult(int index)
        {
            Bitmap b = new Bitmap(resultFrames[anim][index]);
            using (Graphics g = Graphics.FromImage(b))
            using (Font font = new Font("Segoe UI", (float)(12.5 * dpi), FontStyle.Regular, GraphicsUnit.Pixel))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                if (card != null)
                {
                    DrawCard(g);
                    return b;
                }
                int pad = (int)(9 * dpi);
                int maxW = spriteW - (int)(16 * dpi);
                SizeF size = g.MeasureString(bubble, font, maxW - 2 * pad);
                int bw = (int)Math.Ceiling(size.Width) + 2 * pad;
                int bh = (int)Math.Ceiling(size.Height) + (int)(12 * dpi);
                Rectangle box = new Rectangle(spriteX + (int)(8 * dpi), Math.Max(0, bubbleRoom - bh + (int)(6 * dpi)), bw, bh);
                using (GraphicsPath path = Rounded(box, (int)(9 * dpi)))
                using (SolidBrush fill = new SolidBrush(Color.FromArgb(0xF2, 0x2B, 0x1C, 0x18)))
                using (Pen pen = new Pen(Color.FromArgb(0xD3, 0x8F, 0x10), (float)(1.5 * dpi)))
                using (SolidBrush ink = new SolidBrush(Color.FromArgb(0xF6, 0xEC, 0xDC)))
                {
                    g.FillPath(fill, path);
                    g.DrawPath(pen, path);
                    g.DrawString(bubble, font, ink, new RectangleF(box.X + pad, box.Y + (int)(5 * dpi), maxW - 2 * pad, box.Height));
                }
            }
            return b;
        }

        /// <summary>--snapshot: apply the control file's result and save its last frame as a PNG, with no window.</summary>
        public void SaveSnapshot()
        {
            timer.Stop();
            ReadControl();
            if (pendingResult == null) throw new InvalidOperationException("The control file holds no success or error result.");
            ShowResult();
            using (Bitmap b = RenderResult(resultFrames[anim].Count - 1)) b.Save(opt.Snapshot, ImageFormat.Png);
        }

        static GraphicsPath Rounded(Rectangle r, int radius)
        {
            GraphicsPath p = new GraphicsPath();
            int d = radius * 2;
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        // The summary card: a title, up to two usage bars, a few lines and, when it has a link, a button.
        // Anchored just above the ferret's head, its right edge on the window's.
        void DrawCard(Graphics g)
        {
            float u = (float)dpi;
            int pad = (int)Math.Round(12 * dpi);
            int innerW = cardW - 2 * pad;
            Color fillC = Color.FromArgb(0xF4, 0x2B, 0x1C, 0x18), gold = Color.FromArgb(0xE8, 0xAA, 0x28);
            Color cream = Color.FromArgb(0xF6, 0xEC, 0xDC), dim = Color.FromArgb(0xC8, 0xB9, 0xA6), track = Color.FromArgb(0x4A, 0x3A, 0x33);
            using (Font titleFont = new Font("Segoe UI Semibold", 14.5f * u, FontStyle.Regular, GraphicsUnit.Pixel))
            using (Font font = new Font("Segoe UI", 12.5f * u, FontStyle.Regular, GraphicsUnit.Pixel))
            using (Font small = new Font("Segoe UI", 11.5f * u, FontStyle.Regular, GraphicsUnit.Pixel))
            using (StringFormat right = new StringFormat { Alignment = StringAlignment.Far })
            {
                // Measure first, so the card hugs its contents.
                float titleH = card.Title.Length > 0 ? g.MeasureString(card.Title, titleFont, innerW).Height : 0;
                float labelH = g.MeasureString("Ag", small).Height;
                float barH = 7 * u;
                List<float> lineH = new List<float>();
                foreach (string l in card.Lines) lineH.Add(g.MeasureString(l, font, innerW).Height);
                float buttonH = card.Action.Length > 0 && link.Length > 0 ? 28 * u : 0;
                float h = pad;
                if (titleH > 0) h += titleH + 4 * u;
                h += card.Bars.Count * (labelH + 2 * u + barH + 8 * u);
                foreach (float lh in lineH) h += lh + 1 * u;
                if (buttonH > 0) h += 6 * u + buttonH;
                h += pad - 2 * u;
                int bh = (int)Math.Ceiling(h);
                int tail = (int)Math.Round(9 * dpi);
                Rectangle box = new Rectangle(winW - cardW - (int)(4 * dpi), Math.Max(0, bubbleRoom - bh - tail + (int)(10 * dpi)), cardW, Math.Min(bh, bubbleRoom - tail + (int)(10 * dpi)));

                using (GraphicsPath path = Rounded(box, (int)(10 * dpi)))
                using (SolidBrush fill = new SolidBrush(fillC))
                using (Pen pen = new Pen(gold, 1.5f * u))
                {
                    // A small tail down towards the ferret's head.
                    int tx = spriteX + (int)(spriteW * 0.62);
                    Point[] tri = { new Point(tx - tail, box.Bottom - 1), new Point(tx + tail, box.Bottom - 1), new Point(tx + tail / 3, box.Bottom + tail) };
                    g.FillPath(fill, path);
                    g.DrawPath(pen, path);
                    g.FillPolygon(fill, tri);
                    g.DrawLine(pen, tri[1], tri[2]);
                    g.DrawLine(pen, tri[0], tri[2]);
                    using (Pen cover = new Pen(fillC, 2.5f * u)) g.DrawLine(cover, tri[0].X + 2 * u, box.Bottom - 1, tri[1].X - 2 * u, box.Bottom - 1);
                }

                float y = box.Y + pad - 2 * u;
                float x0 = box.X + pad;
                using (SolidBrush goldInk = new SolidBrush(gold))
                using (SolidBrush ink = new SolidBrush(cream))
                using (SolidBrush dimInk = new SolidBrush(dim))
                using (SolidBrush trackFill = new SolidBrush(track))
                {
                    if (titleH > 0)
                    {
                        g.DrawString(card.Title, titleFont, goldInk, new RectangleF(x0, y, innerW, titleH + 2));
                        y += titleH + 4 * u;
                    }
                    foreach (CardBar bar in card.Bars)
                    {
                        g.DrawString(bar.Label, small, ink, x0, y);
                        g.DrawString(bar.Right, small, dimInk, new RectangleF(x0, y, innerW, labelH + 2), right);
                        y += labelH + 2 * u;
                        RectangleF t = new RectangleF(x0, y, innerW, barH);
                        using (GraphicsPath tp = Rounded(Rectangle.Round(t), (int)(3 * dpi))) g.FillPath(trackFill, tp);
                        float fw = (float)(innerW * bar.Used);
                        if (fw >= 2 * u)
                        {
                            Color c = bar.Used < 0.6 ? Color.FromArgb(0x5B, 0xB9, 0x74) : bar.Used < 0.85 ? gold : Color.FromArgb(0xDC, 0x5A, 0x50);
                            using (SolidBrush fb = new SolidBrush(c))
                            using (GraphicsPath fp = Rounded(Rectangle.Round(new RectangleF(x0, y, Math.Max(fw, 6 * u), barH)), (int)(3 * dpi)))
                                g.FillPath(fb, fp);
                        }
                        y += barH + 8 * u;
                    }
                    for (int i = 0; i < card.Lines.Count; i++)
                    {
                        g.DrawString(card.Lines[i], font, ink, new RectangleF(x0, y, innerW, lineH[i] + 2));
                        y += lineH[i] + 1 * u;
                    }
                    if (buttonH > 0)
                    {
                        y += 6 * u;
                        Rectangle btn = Rectangle.Round(new RectangleF(x0, y, innerW, buttonH));
                        using (GraphicsPath bp = Rounded(btn, (int)(8 * dpi)))
                        using (SolidBrush dark = new SolidBrush(Color.FromArgb(0x2B, 0x1C, 0x18)))
                        using (StringFormat mid = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                        {
                            g.FillPath(goldInk, bp);
                            g.DrawString(card.Action, titleFont, dark, btn, mid);
                        }
                    }
                }
            }
        }

        // Take clicks on the card and ferret (only fully transparent pixels let them through), or not.
        void SetClickable(bool on)
        {
            if (clickable == on || !IsHandleCreated) return;
            clickable = on;
            int ex = Native.GetWindowLong(Handle, -20 /* GWL_EXSTYLE */);
            Native.SetWindowLong(Handle, -20, on ? ex & ~Native.WS_EX_TRANSPARENT : ex | Native.WS_EX_TRANSPARENT);
            Cursor = on && link.Length > 0 ? Cursors.Hand : Cursors.Default;
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (!clickable || phase != Phase.Result) return;
            string url = link;
            Log("clicked" + (url.Length > 0 ? " (opening link)" : ""));
            if (url.Length > 0)
            {
                try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
                catch (Exception ex) { Log("could not open the link: " + ex.Message); }
            }
            Leave();
        }

        // Only plain http links to this computer: the card is a pointer to the local dashboard, never
        // a way to run something.
        static string SafeLink(string value)
        {
            Uri u;
            if (string.IsNullOrEmpty(value) || !Uri.TryCreate(value.Trim(), UriKind.Absolute, out u)) return "";
            if (u.Scheme != Uri.UriSchemeHttp) return "";
            if (u.Host != "127.0.0.1" && u.Host != "localhost") return "";
            return u.AbsoluteUri;
        }

        // In device pixels, on the monitor the terminal is on; feet on the taskbar's edge.
        void PlaceOnScreen()
        {
            Native.MONITORINFO mi = new Native.MONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(Native.MONITORINFO));
            Rectangle work = Screen.PrimaryScreen.WorkingArea;
            if (Native.GetMonitorInfo(Native.MonitorFromWindow(terminal, 2 /* nearest */), ref mi))
                work = Rectangle.FromLTRB(mi.rcWork.Left, mi.rcWork.Top, mi.rcWork.Right, mi.rcWork.Bottom);
            workRight = work.Right;
            top = work.Bottom - winH + (int)(2 * dpi);
            homeX = work.Right - spriteW - opt.Margin * dpi; // x is the ferret's left edge; the window starts spriteX before it
            Native.RECT tr;
            if (opt.Position == "beside-terminal" && terminal != IntPtr.Zero && Native.GetWindowRect(terminal, out tr) && tr.Right + spriteW + opt.Margin * dpi <= work.Right)
                homeX = tr.Right + 4 * dpi;
            x = reduced ? homeX : workRight + 4;
            if (reduced) { opacity = 0; facingLeft = false; }
        }

        void Tick()
        {
            double now = clock.Elapsed.TotalMilliseconds;
            double dt = Math.Min(100, now - lastTick);
            lastTick = now;
            stateTime += dt;
            phaseTime += dt;
            sinceRequest += dt;
            if ((ticks++ % 3) == 0) ReadControl();       // ~10 times a second
            if ((ticks % 15) == 0) WatchForAbandonment(); // ~twice a second
            double speed = opt.Speed * dpi;

            switch (phase)
            {
                case Phase.Entering:
                    if (reduced)
                    {
                        opacity = Math.Min(1, phaseTime / 250);
                        if (opacity >= 1) Go(Phase.Searching);
                    }
                    else
                    {
                        x = Math.Max(homeX, x - speed * dt / 1000);
                        if (x <= homeX) Go(Phase.Searching);
                    }
                    break;
                case Phase.Searching:
                    if (!reduced)
                    {
                        // Pace a little either side of home while sniffing.
                        x += paceDir * speed * 0.35 * dt / 1000;
                        if (x < homeX - 70 * dpi) { x = homeX - 70 * dpi; paceDir = 1; facingLeft = false; }
                        if (x > homeX) { x = homeX; paceDir = -1; facingLeft = true; }
                    }
                    if (pendingResult != null) ShowResult();
                    break;
                case Phase.Result:
                    if (phaseTime >= holdMs + AnimLength(anim)) Leave();
                    break;
                case Phase.Leaving:
                    if (reduced)
                    {
                        opacity = Math.Max(0, 1 - phaseTime / 300);
                    }
                    else
                    {
                        x += speed * dt / 1000;
                        double rest = (workRight + 4) - x;
                        double total = (workRight + 4) - homeX;
                        opacity = Math.Max(0, Math.Min(1, rest / (total * 0.6)));
                    }
                    if (opacity <= 0.01 || x > workRight + 4) { Finish(); return; }
                    break;
            }
            Present();
        }

        void Present()
        {
            List<IntPtr> list = (facingLeft ? left : right)[anim];
            int index = FrameIndex(list.Count);
            IntPtr h = phase == Phase.Result && bubble.Length > 0 && resultFrames.ContainsKey(anim) ? BubbleFrame(index) : list[index];
            int px = (int)Math.Round(x) - spriteX;
            byte alpha = (byte)Math.Round(opacity * 255);
            if (h == shownBitmap && alpha == shownAlpha)
            {
                if (px == shownX) return; // nothing changed: no work
                Native.SetWindowPos(Handle, (IntPtr)(-1) /* topmost */, px, top, 0, 0, 0x0001 | 0x0010 /* NOSIZE | NOACTIVATE */);
                shownX = px;
                return;
            }
            IntPtr screen = Native.GetDC(IntPtr.Zero);
            IntPtr mem = Native.CreateCompatibleDC(screen);
            IntPtr old = Native.SelectObject(mem, h);
            Native.POINT dst = new Native.POINT(px, top);
            Native.SIZE size = new Native.SIZE(winW, winH);
            Native.POINT src = new Native.POINT(0, 0);
            Native.BLENDFUNCTION blend = new Native.BLENDFUNCTION { Op = 0, Flags = 0, Alpha = alpha, Format = 1 /* AC_SRC_ALPHA */ };
            Native.UpdateLayeredWindow(Handle, screen, ref dst, ref size, mem, ref src, 0, ref blend, 2 /* ULW_ALPHA */);
            Native.SelectObject(mem, old);
            Native.DeleteDC(mem);
            Native.ReleaseDC(IntPtr.Zero, screen);
            if (!Visible) Show();
            shownBitmap = h;
            shownX = px;
            shownAlpha = alpha;
        }

        int FrameIndex(int count)
        {
            if (reduced)
            {
                // Still poses: the searching pose, then the result's last frame (the "??" frame for errors).
                if (anim == "error") return Math.Min(3, count - 1);
                if (anim == "success") return count - 1;
                return 0;
            }
            int i = (int)(stateTime / opt.Timing[anim][0]);
            if (anim == "success") return Math.Min(i, count - 1);
            if (anim == "error") return Math.Min(i, Math.Min(3, count - 1)); // play up to the "??", hold it
            return i % count;
        }

        void Go(Phase next)
        {
            phase = next;
            phaseTime = 0;
            if (next == Phase.Searching) SetAnim("searching");
        }

        void SetAnim(string name)
        {
            if (anim == name) return;
            anim = name;
            stateTime = 0;
        }

        double AnimLength(string name)
        {
            int[] t = opt.Timing[name];
            int n = name == "error" ? 4 : right[name].Count;
            return t[0] * (n - 1) + t[1];
        }

        void ShowResult()
        {
            facingLeft = false; // "!!" and "??" read the right way round
            SetAnim(pendingResult == "success" ? "success" : "error");
            pendingResult = null;
            Go(Phase.Result);
            SetClickable(card != null || link.Length > 0);
        }

        void Leave()
        {
            SetClickable(false);
            bubble = "";
            card = null;
            link = "";
            facingLeft = false;
            SetAnim("searching");
            Go(Phase.Leaving);
        }

        void Finish()
        {
            // A new request may have arrived during the walk away: come back instead of closing.
            ReadControl();
            if (phase == Phase.Entering) return;
            phase = Phase.Done;
            timer.Stop();
            Log("done");
            Close();
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            foreach (List<IntPtr> l in right.Values) foreach (IntPtr h in l) Native.DeleteObject(h);
            foreach (IntPtr h in left["searching"]) Native.DeleteObject(h);
            foreach (List<Bitmap> l in resultFrames.Values) foreach (Bitmap b in l) b.Dispose();
            foreach (IntPtr h in withBubble.Values) Native.DeleteObject(h);
            base.OnFormClosed(e);
        }

        void WatchForAbandonment()
        {
            if (phase != Phase.Entering && phase != Phase.Searching) return;
            if (pendingResult != null) return; // the answer is in: show it, even though the requester has ended
            bool parentGone = false;
            if (opt.ParentPid > 0 && sinceRequest > 1500)
            {
                try { parentGone = Process.GetProcessById(opt.ParentPid).HasExited; }
                catch (ArgumentException) { parentGone = true; }
            }
            if (parentGone || sinceRequest > opt.MaxMs)
            {
                Log(parentGone ? "requester ended without a result" : "timed out");
                Leave();
            }
        }

        void ReadControl()
        {
            if (string.IsNullOrEmpty(opt.Control)) return;
            try
            {
                DateTime stamp = File.GetLastWriteTimeUtc(opt.Control);
                if (stamp == controlStamp) return;
                controlStamp = stamp;
                string text;
                using (FileStream fs = new FileStream(opt.Control, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    if (fs.Length > 8192) return; // a request is a few short lines; ignore anything else
                    using (StreamReader r = new StreamReader(fs)) text = r.ReadToEnd();
                }
                Dictionary<string, string> kv = new Dictionary<string, string>();
                foreach (string line in text.Split('\n'))
                {
                    int eq = line.IndexOf('=');
                    if (eq > 0) kv[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).TrimEnd('\r');
                }
                long seq;
                if (!kv.ContainsKey("seq") || !long.TryParse(kv["seq"], out seq) || seq <= appliedSeq) return;
                appliedSeq = seq;
                int pid;
                if (kv.ContainsKey("pid") && int.TryParse(kv["pid"], out pid)) opt.ParentPid = pid; // whoever asked last
                Apply(kv.ContainsKey("state") ? kv["state"] : "", kv);
                File.WriteAllText(Path.Combine(Path.GetDirectoryName(opt.Control), "ack.txt"), seq.ToString(CultureInfo.InvariantCulture));
            }
            catch (IOException) { controlStamp = DateTime.MinValue; } // being replaced right now; next tick
            catch (UnauthorizedAccessException) { controlStamp = DateTime.MinValue; }
        }

        void Apply(string state, Dictionary<string, string> kv)
        {
            string summary = kv.ContainsKey("summary") ? kv["summary"] : "";
            Log("request " + state);
            if (state == "searching")
            {
                sinceRequest = 0;
                pendingResult = null;
                if (phase == Phase.Leaving || phase == Phase.Done || phase == Phase.Result)
                {
                    // Another report started: turn back and search again.
                    bubble = "";
                    facingLeft = true;
                    opacity = 1;
                    phase = Phase.Entering;
                    phaseTime = 0;
                    SetAnim("searching");
                    if (!timer.Enabled) timer.Start();
                }
            }
            else if (state == "success" || state == "error")
            {
                pendingResult = state;
                bubble = summary;
                card = Card.From(kv);
                link = SafeLink(kv.ContainsKey("link") ? kv["link"] : "");
                int hold;
                holdMs = kv.ContainsKey("hold") && int.TryParse(kv["hold"], NumberStyles.Integer, CultureInfo.InvariantCulture, out hold)
                    ? Math.Max(1000, Math.Min(600000, hold))
                    : link.Length > 0 ? 120000 : card != null ? Math.Max(opt.HoldMs, 9000) : opt.HoldMs;
                if (phase == Phase.Result || phase == Phase.Leaving) ShowResult();
            }
            else if (state == "cancel")
            {
                pendingResult = null;
                if (phase != Phase.Leaving && phase != Phase.Done) Leave();
            }
        }

        void Log(string message)
        {
            if (string.IsNullOrEmpty(opt.Log)) return;
            try { File.AppendAllText(opt.Log, DateTime.Now.ToString("HH:mm:ss.fff") + " " + message + Environment.NewLine); }
            catch (IOException) { }
        }
    }
}
