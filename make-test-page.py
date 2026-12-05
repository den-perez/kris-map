# Builds test.html: the map page (index.html) pointed at the test API (test-api.texdirt.com, a copy of the database),
# with its own saved data. Rerun after changing index.html: python3 make-test-page.py. Each swap must match exactly once.
s = open('index.html').read()
def swap(old, new):
    global s
    assert s.count(old) == 1, 'index.html changed, fix make-test-page.py: ' + old[:70]
    s = s.replace(old, new)

swap('<title>Project</title>', '<title>TEST Project</title>')
# The page sets its title in two places: when the map names arrive (indented, inside apiMaps) and once at load.
swap('  document.title = `Project`;\n}', '  document.title = `TEST Project`;\n}')
swap('\ndocument.title = `Project`;\n', '\ndocument.title = `TEST Project`;\n')
# Own storage, so the test page can't sign you out of the live map or overwrite its saved copy (same site).
swap("<script>\n// Not inside other sites' pages", """<script>
// TEST COPY (made by make-test-page.py): every saved key is prefixed "test:" so it never touches the live map's.
const localStorage = { getItem: k => window.localStorage.getItem('test:' + k),
  setItem: (k, v) => window.localStorage.setItem('test:' + k, v), removeItem: k => window.localStorage.removeItem('test:' + k) };
// Not inside other sites' pages""")
swap("const forgetSaved = () => Object.keys(localStorage).filter(k => /^(data|pass|changes|view)(_|$)/.test(k)).forEach(k => localStorage.removeItem(k));",
     "const forgetSaved = () => Object.keys(window.localStorage).filter(k => /^test:(data|pass|changes|view)(_|$)/.test(k)).forEach(k => window.localStorage.removeItem(k));")
# Not registering the offline helper: it would cache this page as the live map's offline copy.
swap("if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});\n", '')
swap("'https://api.texdirt.com'", "'https://test-api.texdirt.com'")
swap('href="https://api.texdirt.com"', 'href="https://test-api.texdirt.com"')
assert 'api.texdirt.com' not in s.replace('test-api.texdirt.com', ''), 'test page still points at the live API'
open('test.html', 'w').write(s)
print('test.html written')
