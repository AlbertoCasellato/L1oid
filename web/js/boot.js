// Runs before the first paint: restores colours, text size and name so nothing flashes.
try {
  var look = JSON.parse(localStorage.getItem('l1oid.look') || 'null');
  if (look && look.vars) {
    var root = document.documentElement;
    for (var k in look.vars) root.style.setProperty(k, look.vars[k]);
    root.style.colorScheme = look.scheme;
    root.style.fontSize = look.size;
    root.dataset.corners = look.corners;
    if (look.name) document.title = look.name;
  }
} catch (e) { /* storage unavailable: default look is used */ }
