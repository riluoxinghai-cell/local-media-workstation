using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class Panel : Form {
    readonly WebView2 view = new WebView2();
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly string root;
    readonly bool test;
    int resourceCount, blockedResources, navigationCount, blockedNavigations, popups;
    const string Origin = "https://workstation.invalid/";
    static int result = 1;

    Panel(string project, bool smoke) {
        root = project;
        test = smoke;
        Text = "本地素材工作站";
        Width = 1360;
        Height = 880;
        MinimumSize = new System.Drawing.Size(980,650);
        StartPosition = FormStartPosition.CenterScreen;
        if (test) { Opacity = 0; ShowInTaskbar = false; }
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        Shown += Initialize;
    }

    async void Initialize(object sender, EventArgs args) {
        try {
            var settings = new CoreWebView2EnvironmentOptions("--disable-background-networking --disable-sync");
            var env = await CoreWebView2Environment.CreateAsync(null,
                Path.Combine(root,"local",test ? "test-view" : "desktop-view"), settings);
            await view.EnsureCoreWebView2Async(env);
            var core = view.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.SetVirtualHostNameToFolderMapping("workstation.invalid", Path.Combine(root,"frontend"),
                CoreWebView2HostResourceAccessKind.DenyCors);
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (s,e) => {
                if (test) resourceCount++;
                string uri = e.Request.Uri;
                if (!uri.StartsWith(Origin, StringComparison.Ordinal) &&
                    !uri.StartsWith("blob:" + Origin, StringComparison.Ordinal) &&
                    !uri.StartsWith("data:image/", StringComparison.Ordinal)) {
                    if (test) blockedResources++;
                    e.Response = env.CreateWebResourceResponse(null,403,"Offline","");
                }
            };
            core.NavigationStarting += (s,e) => {
                e.Cancel = !e.Uri.StartsWith(Origin, StringComparison.Ordinal);
                if (test) {
                    navigationCount++;
                    if (e.Cancel) blockedNavigations++;
                }
            };
            core.NewWindowRequested += (s,e) => {
                if (test) popups++;
                e.Handled = true;
            };
            core.WebMessageReceived += Receive;
            var bridge = File.ReadAllText(Path.Combine(root,"backend","panel.js"));
            await core.AddScriptToExecuteOnDocumentCreatedAsync(bridge);
            if (test) await core.AddScriptToExecuteOnDocumentCreatedAsync(
                File.ReadAllText(Path.Combine(root,"tests","desktop_smoke.js")));
            new Thread(ReadReplies) {IsBackground=true}.Start();
            core.Navigate(Origin + "index.html#desktop");
            result = 0;
        } catch(Exception ex) {
            Console.Error.WriteLine(ex);
            Close();
        }
    }

    void Receive(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
        if (!e.Source.StartsWith(Origin, StringComparison.Ordinal)) return;
        var msg = e.WebMessageAsJson;
        var data = json.Deserialize<Dictionary<string,object>>(msg);
        if (test && (string)data["method"] == "_smoke") {
            // Collect counts only. Do not record origins, user paths or content.
            var report = (Dictionary<string,object>)data["result"];
            report["webview"] = new {resourceCount, blockedResources, navigationCount,
                                     blockedNavigations, popups};
            msg = json.Serialize(data);
        }
        if (!test && (string)data["method"] == "chooseDirectory") {
            using (var picker = new FolderBrowserDialog()) {
                picker.Description = "请选择本机目录";
                string path = picker.ShowDialog(this) == DialogResult.OK ? picker.SelectedPath : null;
                view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {id=data["id"],result=new {path}}));
            }
        } else {
            Console.WriteLine(msg);
            Console.Out.Flush();
        }
    }

    void ReadReplies() {
        try {
            while (true) {
                string line = Console.ReadLine();
                if (line == null) break;
                BeginInvoke(new Action(() => view.CoreWebView2.PostWebMessageAsJson(line)));
            }
            BeginInvoke(new Action(Close));
        } catch (InvalidOperationException) {}
    }

    [STAThread]
    static int Main(string[] args) {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        Application.EnableVisualStyles();
        Application.Run(new Panel(args[0],args.Length>1 && args[1]=="--smoke"));
        return result;
    }
}
