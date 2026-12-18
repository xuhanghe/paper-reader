import { fetchPlain, fetchViaChrome, fetchViaChromePdf } from "@/lib/fetch-page";

export const runtime = "nodejs";

// Reading a URL for the Reader: as HTML for the snapshot viewer, or rendered
// to a PDF. How each is fetched is in lib/fetch-page.ts.
export async function POST(req: Request) {
  const { url, format } = await req.json();

  let parsed: URL;
  try {
    parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
  } catch {
    return Response.json({ error: "Please provide a valid http(s) URL." }, { status: 400 });
  }

  if (format === "pdf") {
    // One retry: sites occasionally rate-limit a first headless request
    const pdf = (await fetchViaChromePdf(parsed)) ?? (await fetchViaChromePdf(parsed));
    if (!pdf) {
      return Response.json(
        { error: "Could not render that page to PDF — the site blocked access or timed out." },
        { status: 502 }
      );
    }
    return Response.json({
      kind: "pdf",
      pdf_base64: `data:application/pdf;base64,${pdf.pdfBase64}`,
      title: pdf.title,
      finalUrl: pdf.finalUrl,
      math_rendered: pdf.mathRendered,
    });
  }

  const result = (await fetchPlain(parsed)) ?? (await fetchViaChrome(parsed));
  if (!result) {
    return Response.json(
      { error: "Could not fetch that page — the site blocked both direct and browser-based access, or timed out." },
      { status: 502 }
    );
  }

  let { html } = result;
  // Inject <base> so relative images/styles resolve inside the iframe
  const baseTag = `<base href="${result.finalUrl}">`;
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${baseTag}`);
  } else {
    html = baseTag + html;
  }

  return Response.json({ html, title: result.title, finalUrl: result.finalUrl });
}
