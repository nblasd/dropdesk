import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ArrowLeftRight, Download } from "lucide-react";
import manifest from "../../../extensions/aliexpress/manifest.json";
import styles from "./extension.module.css";

export const metadata: Metadata = {
  title: "AliExpress Price Checker — DropDesk",
  description: "Download and install the DropDesk Chrome extension to check your AliExpress listing prices.",
};

export default function ExtensionPage() {
  return (
    <main className={`landing-page ${styles.page}`}>
      <header className="landing-nav">
        <Link href="/" className="landing-brand">
          <span className="brand-mark"><ArrowLeftRight size={19} strokeWidth={2.4} aria-hidden="true" /></span>
          <span>dropdesk<span className="brand-dot">.</span></span>
        </Link>
        <Link href="/" className="landing-text-link"><ArrowLeft size={15} aria-hidden="true" /> Back to DropDesk</Link>
      </header>

      <div className={styles.content}>
        <section className={styles.intro} aria-labelledby="extension-title">
          <h1 id="extension-title">AliExpress Price Checker</h1>
          <p>Check the displayed USD price of your AliExpress listings and get an alert when it rises above your saved source price.</p>
          <a href="/extension/download" download className={`landing-button landing-button-dark ${styles.download}`}>
            <Download size={18} aria-hidden="true" /> Download extension (.zip)
          </a>
          <p className={styles.compatibility}>Version {manifest.version} · Desktop Chrome and Edge</p>
        </section>

        <section className={styles.steps} aria-labelledby="installation-title">
          <h2 id="installation-title">Add to Chrome</h2>
          <ol>
            <li>Extract the downloaded ZIP.</li>
            <li>Open <code>chrome://extensions</code> and turn on <strong>Developer mode</strong>.</li>
            <li>Click <strong>Load unpacked</strong> and select the extracted <code>dropdesk-aliexpress</code> folder containing <code>manifest.json</code>.</li>
            <li>Reload DropDesk, open <strong>Listings</strong>, and click <strong>Check AliExpress</strong>.</li>
          </ol>
          <p>In Edge, open <code>edge://extensions</code> for the same steps.</p>
        </section>
      </div>
    </main>
  );
}
