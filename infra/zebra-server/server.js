// server.js — PC Windows zebra-serveur (Verviers Dépannage)
// ============================================================
// Tourne sur le PC Windows local (IP 192.168.129.54) via tâche planifiée
// "ZebraServer" qui auto-démarre au boot. Exposé en ngrok sur
// https://palaeobiologic-carola-steeply.ngrok-free.dev
//
// Endpoints :
//   - GET  /health     : healthcheck
//   - POST /print      : flow LEGACY, le PC compose le ZPL depuis des champs
//                        métier (qrUrl, motif, date, note, plate, vin, brand,
//                        model). Utilisé par lib/print/zebra.ts dans VD Soft.
//   - GET  /status     : état de l'imprimante lu par Windows et par l'imprimante (07/12/2026).
//   - POST /print-raw  : flow NOUVEAU, le PC reçoit du ZPL déjà composé par
//                        VD Soft. Utilisé par lib/print/zebra-raw.ts.
//                        Permet N designs côté VD Soft sans modifier ce serveur.
//
// Imprimante : Zebra ZD421, 203dpi, USB.
// Driver Windows : "ZDesigner ZD421-203dpi ZPL" en mode passthrough/raw.
// Méthode d'impression : P/Invoke winspool.drv (RawPrint) pour garantir le
// passage du ZPL brut sans interprétation par le spouler Windows.
//
// Versioning : ce fichier est versionné dans le repo verviers-app
// (infra/zebra-server/server.js). Toute modif doit y être faite, puis
// déployée sur le PC. Pour redémarrer : Planificateur de tâches Windows
// → tâche "ZebraServer" → Fin + Démarrer.

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { exec } = require("child_process");
const os = require("os");

const app = express();
const PRINTER_NAME = "ZDesigner ZD421-203dpi ZPL";
const SERVER_PORT  = 3000;

app.use(cors());
app.use(express.json({ limit: "1mb" }));

// ─────────────────────────────────────────────────────────────────────
// LEGACY : compose le ZPL côté PC depuis les champs métier
// Utilisé par l'endpoint /print (compat ascendante avec lib/print/zebra.ts).
// Template équivalent côté VD Soft : src/lib/print/zpl-templates/parc-label.ts.
// ─────────────────────────────────────────────────────────────────────
function buildZpl({ qrUrl, motif, date, note, plate, vin, brand, model }) {
  const clean = (s) =>
    (s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-zA-Z0-9 \-\/\.\,\(\)]/g, "")
      .substring(0, 40);

  const motifClean  = clean(motif);
  const dateClean   = clean(date);
  const noteClean   = clean(note);
  const plateClean  = clean(plate);
  const vinClean    = (vin || "").replace(/[^A-Z0-9]/gi, "").substring(0, 17).toUpperCase();
  const brandModel  = clean([brand, model].filter(Boolean).join(" "));

  // ZD421 203dpi - 812x609 dots
  let zpl = `^XA
^POI
^PW812
^LL609
^LS0
~SD30
^PR2

^FO126,5
^BQN,2,12
^FDQA,${qrUrl}^FS

^FO20,415
^A0N,55,55
^FD${motifClean}^FS

^FO400,420
^A0N,50,50
^FD${dateClean}^FS`;

  // Marque / Modele
  if (brandModel) {
    zpl += `
^FO20,472
^A0N,30,30
^FD${brandModel}^FS`;
  }

  // Plaque
  if (plateClean) {
    zpl += `
^FO20,505
^A0N,30,30
^FDImmat: ${plateClean}^FS`;
  }

  // VIN
  if (vinClean) {
    zpl += `
^FO20,538
^A0N,26,26
^FDVIN: ${vinClean}^FS`;
  }

  // Note
  if (noteClean) {
    zpl += `
^FO20,568
^A0N,28,28
^FD${noteClean}^FS`;
  }

  zpl += "\n^XZ\n";
  return zpl;
}

// ─────────────────────────────────────────────────────────────────────
// Helper commun : envoie un ZPL brut a l'imprimante via P/Invoke winspool.drv
// Garantit le mode RAW (pas d'interpretation du spouler Windows).
// Utilise par /print ET /print-raw.
// ─────────────────────────────────────────────────────────────────────
function printZpl(zpl) {
  return new Promise((resolve, reject) => {
    const tmpFile = path.join(os.tmpdir(), `zebra_${Date.now()}.zpl`);
    fs.writeFileSync(tmpFile, zpl, "ascii");

    const ps = `
$printerName = "${PRINTER_NAME}"
$file = "${tmpFile.replace(/\\/g, "\\\\")}"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawPrint {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    public struct DOCINFO {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool ClosePrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern int StartDocPrinter(IntPtr h, int l, ref DOCINFO d);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool EndDocPrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool StartPagePrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool EndPagePrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool WritePrinter(IntPtr h, IntPtr b, int c, out int w);
}
"@
$bytes = [System.IO.File]::ReadAllBytes($file)
$h = [IntPtr]::Zero
[RawPrint]::OpenPrinter($printerName, [ref]$h, [IntPtr]::Zero) | Out-Null
$di = New-Object RawPrint+DOCINFO
$di.pDocName = "ZPL"
$di.pDataType = "RAW"
[RawPrint]::StartDocPrinter($h, 1, [ref]$di) | Out-Null
[RawPrint]::StartPagePrinter($h) | Out-Null
$ptr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
[System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
$w = 0
[RawPrint]::WritePrinter($h, $ptr, $bytes.Length, [ref]$w) | Out-Null
[System.Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
[RawPrint]::EndPagePrinter($h) | Out-Null
[RawPrint]::EndDocPrinter($h) | Out-Null
[RawPrint]::ClosePrinter($h) | Out-Null
Write-Output "OK"
`;

    const psFile = path.join(os.tmpdir(), `print_${Date.now()}.ps1`);
    fs.writeFileSync(psFile, ps, "utf8");

    exec(`powershell -ExecutionPolicy Bypass -File "${psFile}"`, (err, stdout, stderr) => {
      try { fs.unlinkSync(tmpFile); } catch (_) {}
      try { fs.unlinkSync(psFile); } catch (_) {}
      if (err) reject(new Error(stderr || err.message));
      else resolve();
    });
  });
}

// ─────────────────────────────────────────────────────────────────────
// ÉTAT DE L'IMPRIMANTE (Olivier 07/12/2026) : après la coupure du samedi 05/12, l'imprimante était en erreur mais
// le PC acceptait les étiquettes : VD Soft les notait « imprimées », aucune alerte n'est partie et 22 étiquettes ont
// été perdues jusqu'au lundi. Désormais le PC lit l'état avant d'imprimer et REFUSE l'étiquette si l'imprimante est
// en erreur : VD Soft la met en file d'attente (réessai automatique) et l'alerte Telegram part.
// Deux sources, chacune facultative :
//   1. Windows (Win32_Printer + file du spouleur) : imprimante hors ligne, étiquettes bloquées dans Windows ;
//   2. l'imprimante elle-même (commande ~HS lue par le câble USB) : plus d'étiquettes, pause, capot ouvert, ruban…
// Si rien n'est lisible, l'état est « inconnu » et l'impression continue comme avant (jamais de blocage à tort).
// ─────────────────────────────────────────────────────────────────────
const HS_DOC = "VDSOFT-ETAT";

function runPs(script, timeoutMs) {
  return new Promise((resolve) => {
    const psFile = path.join(os.tmpdir(), `etat_${Date.now()}_${Math.random().toString(36).slice(2)}.ps1`);
    fs.writeFileSync(psFile, script, "utf8");
    exec(`powershell -ExecutionPolicy Bypass -File "${psFile}"`, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      try { fs.unlinkSync(psFile); } catch (_) {}
      resolve(err ? null : String(stdout || "").trim());
    });
  });
}

async function etatWindows() {
  const out = await runPs(`
$ErrorActionPreference = "SilentlyContinue"
$n = "${PRINTER_NAME}"
$p = Get-CimInstance Win32_Printer -Filter "Name='$n'"
$j = @(Get-PrintJob -PrinterName $n | Where-Object { $_.DocumentName -ne "${HS_DOC}" })
$oldest = 0
if ($j.Count -gt 0) { $oldest = [int]((Get-Date) - (($j | Sort-Object SubmittedTime | Select-Object -First 1).SubmittedTime)).TotalSeconds }
[pscustomobject]@{ found = [bool]$p; status = [int]$p.PrinterStatus; error = [int]$p.DetectedErrorState; offline = [bool]$p.WorkOffline; jobs = $j.Count; oldest = $oldest } | ConvertTo-Json -Compress
`, 8000);
  try { return out ? JSON.parse(out.split(/\r?\n/).pop()) : null; } catch (_) { return null; }
}

// ~HS : l'imprimante répond 3 lignes <STX>…<ETX>. Lecture par le même canal USB (ReadPrinter), au mieux en 2 s.
async function etatImprimante() {
  const out = await runPs(`
$printerName = "${PRINTER_NAME}"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawEtat {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    public struct DOCINFO {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool ClosePrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern int StartDocPrinter(IntPtr h, int l, ref DOCINFO d);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool EndDocPrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool WritePrinter(IntPtr h, IntPtr b, int c, out int w);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode)] public static extern bool ReadPrinter(IntPtr h, IntPtr b, int c, out int r);
}
"@
$h = [IntPtr]::Zero
if (-not [RawEtat]::OpenPrinter($printerName, [ref]$h, [IntPtr]::Zero)) { exit 0 }
$di = New-Object RawEtat+DOCINFO
$di.pDocName = "${HS_DOC}"
$di.pDataType = "RAW"
[RawEtat]::StartDocPrinter($h, 1, [ref]$di) | Out-Null
$bytes = [System.Text.Encoding]::ASCII.GetBytes("~HS")
$ptr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
[System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
$w = 0
[RawEtat]::WritePrinter($h, $ptr, $bytes.Length, [ref]$w) | Out-Null
[System.Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
[RawEtat]::EndDocPrinter($h) | Out-Null
$buf = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(1024)
$txt = ""
for ($i = 0; $i -lt 10; $i++) {
  Start-Sleep -Milliseconds 200
  $r = 0
  if ([RawEtat]::ReadPrinter($h, $buf, 1024, [ref]$r) -and $r -gt 0) {
    $b = New-Object byte[] $r
    [System.Runtime.InteropServices.Marshal]::Copy($buf, $b, 0, $r)
    $txt += [System.Text.Encoding]::ASCII.GetString($b)
    if (([regex]::Matches($txt, [char]3)).Count -ge 3) { break }
  }
}
[System.Runtime.InteropServices.Marshal]::FreeHGlobal($buf)
[RawEtat]::ClosePrinter($h) | Out-Null
Write-Output (($txt -replace [char]2, "<") -replace [char]3, ">")
`, 6000);
  if (!out || !out.includes("<")) return null;
  const lignes = [...out.matchAll(/<([^>]*)>/g)].map((m) => m[1].split(","));
  if (lignes.length < 2) return null;
  const [l1, l2] = lignes;
  const flag = (v) => String(v || "").trim() === "1";
  const causes = [];
  if (flag(l1[1])) causes.push("plus d'étiquettes ou capteur d'étiquettes déréglé");
  if (flag(l1[2])) causes.push("imprimante en pause");
  if (flag(l1[5])) causes.push("mémoire de réception pleine");
  if (flag(l1[9])) causes.push("mémoire corrompue");
  if (flag(l1[10])) causes.push("tête d'impression trop froide");
  if (flag(l1[11])) causes.push("tête d'impression trop chaude");
  if (flag(l2[2])) causes.push("capot ouvert");
  if (flag(l2[3])) causes.push("ruban terminé ou mal engagé");
  return { causes, brut: out.slice(0, 300) };
}

let cacheEtat = null; // { at, etat }
async function lireEtat(maxAgeMs = 15000) {
  if (cacheEtat && Date.now() - cacheEtat.at < maxAgeMs) return cacheEtat.etat;
  const win = await etatWindows();
  const causes = [];
  if (win) {
    if (!win.found) causes.push("imprimante introuvable dans Windows");
    if (win.offline || win.status === 7 || win.error === 9) causes.push("imprimante hors ligne pour Windows (câble USB, courant)");
    if ([4, 7, 8, 10].includes(win.error)) causes.push({ 4: "plus d'étiquettes", 7: "capot ouvert", 8: "bourrage", 10: "intervention demandée" }[win.error]);
    if (win.jobs > 0 && win.oldest > 120) causes.push(`${win.jobs} étiquette(s) bloquée(s) dans Windows depuis ${Math.round(win.oldest / 60)} min`);
  }
  // L'imprimante n'est interrogée que si Windows ne la dit pas déjà injoignable (sinon la question resterait en file).
  const hs = causes.length ? null : await etatImprimante();
  if (hs) causes.push(...hs.causes);
  const lisible = !!win || !!hs;
  const etat = {
    pret: causes.length ? false : (hs ? true : null), // null = inconnu : on imprime comme avant
    causes,
    source: hs ? "imprimante" : win ? "windows" : null,
    windows: win,
    lisible,
    lu_a: new Date().toISOString(),
  };
  cacheEtat = { at: Date.now(), etat };
  return etat;
}

app.get("/status", async (req, res) => {
  const etat = await lireEtat(Number(req.query.fresh) ? 0 : 15000);
  res.json({ ok: true, printer: PRINTER_NAME, ...etat });
});

// ─────────────────────────────────────────────────────────────────────
// Healthcheck
// ─────────────────────────────────────────────────────────────────────
app.get("/health", (req, res) => res.json({ ok: true }));

app.get("/", (req, res) => {
  res.json({
    ok: true,
    service: "Zebra Print Server (Verviers Depannage)",
    endpoints: [
      "GET  /health     - healthcheck",
      "POST /print      - legacy, body { qrUrl, motif, date, note, plate, vin, brand, model }",
      "POST /print-raw  - body { zpl }",
      "GET  /status     - état de l'imprimante (?fresh=1 pour relire)",
    ],
    printer: PRINTER_NAME,
  });
});

// ─────────────────────────────────────────────────────────────────────
// LEGACY : POST /print
// Body : { qrUrl, motif, date, note, plate, vin, brand, model }
// → le PC compose le ZPL via buildZpl() puis imprime
// ─────────────────────────────────────────────────────────────────────
app.post("/print", async (req, res) => {
  const { qrUrl, motif, date, note, plate, vin, brand, model } = req.body;
  if (!qrUrl) return res.status(400).json({ ok: false, error: "qrUrl requis" });
  console.log(`[PRINT] ${new Date().toLocaleTimeString()} - ${motif} ${date} ${plate || ""}`);
  console.log(`[QR] ${qrUrl}`);
  try {
    await printZpl(buildZpl({ qrUrl, motif, date, note, plate, vin, brand, model }));
    console.log("[OK] Imprime");
    res.json({ ok: true });
  } catch (err) {
    console.error(`[ERR] ${err.message}`);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────
// NOUVEAU : POST /print-raw
// Body : { zpl: "^XA...^XZ" } deja compose par VD Soft.
// → le PC fait juste le forwarding a l'imprimante via la meme methode P/Invoke.
//
// Permet N designs differents cote VD Soft sans modifier ce serveur :
// etiquettes parc, restitution, AVP, destruction, transfert, etc.
// Chaque template ZPL est versionne dans le repo verviers-app sous
// src/lib/print/zpl-templates/.
// ─────────────────────────────────────────────────────────────────────
app.post("/print-raw", async (req, res) => {
  const { zpl } = req.body;
  if (!zpl || typeof zpl !== "string" || !zpl.includes("^XA")) {
    return res.status(400).json({ ok: false, error: "zpl manquant ou invalide (doit contenir ^XA)" });
  }
  console.log(`[PRINT-RAW] ${new Date().toLocaleTimeString()} - ${zpl.length} chars`);
  // Imprimante en erreur : refus explicite. VD Soft garde l'étiquette en file et la renvoie seul (07/12/2026).
  // Une commande de réglage (~ seul, sans étiquette) passe toujours : c'est ce qui sert à débloquer à distance.
  const estEtiquette = /\^XA[\s\S]*\^F[DO]/.test(zpl);
  if (estEtiquette) {
    const etat = await lireEtat();
    if (etat.pret === false) {
      console.error(`[REFUS] imprimante en erreur : ${etat.causes.join(", ")}`);
      return res.status(503).json({ ok: false, error: `Imprimante en erreur : ${etat.causes.join(", ")}`, etat });
    }
  }
  try {
    await printZpl(zpl);
    console.log("[OK] Imprime (raw)");
    res.json({ ok: true });
  } catch (err) {
    console.error(`[ERR] ${err.message}`);
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(SERVER_PORT, "0.0.0.0", () => {
  console.log("========================================");
  console.log(" Serveur Zebra ZD421 - Verviers Depannage");
  console.log(`  http://192.168.129.54:${SERVER_PORT}`);
  console.log(" Endpoints : GET /health, POST /print, POST /print-raw");
  console.log("========================================");
});
