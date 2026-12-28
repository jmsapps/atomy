function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function startPageHtml(projectUrl: string | null): string {
  const project =
    projectUrl === null
      ? ""
      : `<p><button type="button" id="project">Open the project URL</button>` +
        `<span class="muted"> ${escapeHtml(projectUrl)}</span></p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Atomy start page</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
<style>
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; padding: 3rem 1.5rem; color: #111827;
         background: #f9fafb; }
  main { max-width: 34rem; margin: 0 auto; }
  h1 { margin: 0 0 0.75rem; line-height: 0; }
  .brand { height: 32px; width: auto; }
  .muted { color: #4b5563; }
  form { display: flex; gap: 0.5rem; margin: 1.5rem 0 0.5rem; }
  input { flex: 1; font: inherit; padding: 0.5rem; border: 1px solid #9ca3af; border-radius: 4px; }
  button { font: inherit; padding: 0.5rem 0.9rem; border-radius: 4px; border: 1px solid #1f2937;
           background: #1f2937; color: #f9fafb; cursor: pointer; }
  .error { color: #b91c1c; min-height: 1.5rem; }
</style>
</head>
<body>
<main>
  <h1><img class="brand" src="/atomy-logo.svg" alt="Atomy" /></h1>
  <p class="muted">Enter an address to explore. Nothing here is recorded.</p>
  <form id="go">
    <label for="address" class="muted">Address</label>
    <input id="address" name="address" type="text" autocomplete="off" spellcheck="false"
           placeholder="https://example.test" autofocus />
    <button type="submit">Go</button>
  </form>
  <p class="error" role="alert" id="problem"></p>
  ${project}
</main>
<script>
  var problem = document.getElementById("problem");
  var address = document.getElementById("address");
  function open(value) {
    var trimmed = (value || "").trim();
    if (trimmed === "") { problem.textContent = "Enter an address."; return; }
    if (!/^https?:\\/\\//i.test(trimmed)) {
      problem.textContent = "Enter an absolute address, including http:// or https://.";
      return;
    }
    var parsed;
    try { parsed = new URL(trimmed); } catch (error) {
      problem.textContent = "That address could not be understood.";
      return;
    }
    if (parsed.username !== "" || parsed.password !== "") {
      problem.textContent = "Remove the username and password from the address.";
      return;
    }
    problem.textContent = "";
    window.location.href = parsed.toString();
  }
  document.getElementById("go").addEventListener("submit", function (event) {
    event.preventDefault();
    open(address.value);
  });
  var project = document.getElementById("project");
  if (project) {
    project.addEventListener("click", function () { open(project.nextElementSibling.textContent); });
  }
</script>
</body>
</html>`;
}
