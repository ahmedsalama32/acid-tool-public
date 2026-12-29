const { execFileSync } = require("child_process");

function dpapi(mode, text) {
    const script = [
        "Add-Type -AssemblyName System.Security",
        "$in = [Console]::In.ReadToEnd()",
        mode === "protect"
            ? "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($in), $null, 'CurrentUser'))"
            : "[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in), $null, 'CurrentUser'))",
    ].join("; ");
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " + script], { input: text, encoding: "utf8", windowsHide: true }).trim();
}

const protect = text => dpapi("protect", String(text));
const unprotect = text => dpapi("unprotect", String(text));

module.exports = { protect, unprotect };
