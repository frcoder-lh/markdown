/**
 * 参数
 *
 */
var welcomeDocName = "欢迎使用";
var welcomeDocContent = "hello world!";
var welcomeDocUrl = "welcome.md";

// 渲染与保存的延迟（毫秒），避免每敲一个字符就整篇重新渲染、写一次localStorage
var renderDelay = 120;
var saveDelay = 500;
var renderTimer = null;
var saveTimer = null;
var outFrame = null;
var outBody = null;
var lastRendered = null;
var lastSaved = null;
var docLoaded = false;

/**
 * 编辑器
 *
 */
ace.require("ace/ext/language_tools");
var editor = ace.edit("in");
editor.focus();
editor.setFontSize(12);
editor.setReadOnly(false);
editor.setOption("wrap", "free");
editor.setShowPrintMargin(false);
editor.setOptions({
    enableBasicAutocompletion: true,
    enableSnippets: true,
    enableLiveAutocompletion: true
});

/**
 * markdown解析与代码高亮
 *
 */
function escapeHtml(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function highlightCode(code, lang) {
    if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, {language: lang}).value;
    return hljs.highlightAuto(code).value;
}

// 标题层级偏移量，由 computeHeadingShift 每次渲染前算好
var headingShift = 0;

// 设置项：段首缩进，值存在 localStorage 里，默认关闭
var indentKey = "fr-indent";
var indentEnabled = false;

function applyIndent() {
    var body = getOutBody();
    if (body == null) return;
    if (indentEnabled) body.classList.add("indent-first-line");
    else body.classList.remove("indent-first-line");
}

function initSettings() {
    indentEnabled = localStorage.getItem(indentKey) === "1";
    $("#set-indent").prop("checked", indentEnabled);

    $("#settings").click(function (e) {
        e.stopPropagation();
        $("#settings-panel").toggleClass("show");
    });
    $("#settings-panel").click(function (e) {
        e.stopPropagation();
    });
    $(document).on("click", function () {
        $("#settings-panel").removeClass("show");
    });
    $("#set-indent").on("change", function () {
        indentEnabled = this.checked;
        localStorage.setItem(indentKey, indentEnabled ? "1" : "0");
        applyIndent();
    });

    applyIndent();
}

// 找出文档中实际用到的最深标题级别
function maxHeadingDepth(tokens, depth) {
    for (var i = 0; i < tokens.length; i++) {
        var t = tokens[i];
        if (t.type === "heading" && t.depth > depth) depth = t.depth;
        if (t.tokens) depth = maxHeadingDepth(t.tokens, depth);
        if (t.items) {
            for (var j = 0; j < t.items.length; j++) {
                if (t.items[j].tokens) depth = maxHeadingDepth(t.items[j].tokens, depth);
            }
        }
    }
    return depth;
}

// 智能对齐层级：最深的一级标题固定渲染为 h6，其余按相对关系上移
// 例：只用到 # 时渲染为 h6；用到 # 和 ## 时分别渲染为 h5、h6
function computeHeadingShift(tokens) {
    var maxDepth = maxHeadingDepth(tokens, 0);
    return maxDepth ? 6 - maxDepth : 0;
}

function headingLevel(depth) {
    var level = depth + headingShift;
    return level > 6 ? 6 : level < 1 ? 1 : level;
}

marked.use({
    gfm: true,
    breaks: true,
    renderer: {
        // 支持 "## 标题@{锚点}" 写法：生成id并把@{...}从标题文字中去掉
        heading: function (token) {
            var html = this.parser.parseInline(token.tokens);
            var level = headingLevel(token.depth);
            var anchor = token.text.match(/@\{(.*)\}/);
            if (anchor == null) return "<h" + level + ">" + html + "</h" + level + ">\n";
            return "<h" + level + ' id="' + anchor[1] + '">' + html.replace(anchor[0], "") +
                "</h" + level + ">\n";
        },
        // 支持 "~~~语言@颜色" 写法：颜色写到pre上，语言写到code上
        code: function (token) {
            var lang = (token.lang || "").trim();
            var codeClass = "", preClass = "";
            if (lang) {
                var parts = lang.split("@");
                lang = parts[0];
                if (lang) codeClass = ' class="lang-' + escapeHtml(lang) + '"';
                if (parts[1]) preClass = ' class="' + escapeHtml(parts[1]) + '"';
            }
            var code = token.text, escaped = token.escaped;
            var highlighted = highlightCode(code, lang);
            if (highlighted != null && highlighted !== code) {
                escaped = true;
                code = highlighted;
            }
            return "<pre" + preClass + "><code" + codeClass + ">" + (escaped ? code : escapeHtml(code)) +
                "\n</code></pre>\n";
        },
        // 站内锚点补 target="_self"，否则会受 out.html 的 <base target="_blank"> 影响而打开新标签
        link: function (token) {
            var html = this.parser.parseInline(token.tokens);
            var out = '<a href="' + token.href + '"';
            if (token.title) out += ' title="' + escapeHtml(token.title) + '"';
            if (token.href.charAt(0) === "#") out += ' target="_self"';
            return out + ">" + html + "</a>";
        }
    }
});

/**
 * 编辑器内查找
 * 这里这份 ace.js 没打包 searchbox 扩展，Ctrl+F 会被浏览器默认行为接管；
 * 而 ace 是虚拟滚动，DOM 里只有可视区域那几行文字，浏览器原生查找搜不到下半篇内容。
 * 所以补一个自己的查找框，走 ace 的 find / findNext 接口。
 */
function initFind() {
    var bar = document.getElementById("find-bar");
    var input = document.getElementById("find-input");
    var info = document.getElementById("find-info");
    var lastQuery = "";

    function countMatches(q) {
        if (!q) return 0;
        var text = editor.getSession().getValue().toLowerCase();
        var target = q.toLowerCase();
        var count = 0, index = text.indexOf(target);
        while (index !== -1) {
            count++;
            index = text.indexOf(target, index + target.length);
        }
        return count;
    }

    function showCount(q) {
        if (!q) {
            info.textContent = "";
            return;
        }
        var count = countMatches(q);
        info.textContent = count ? count + " 处" : "无结果";
    }

    function search(backwards) {
        var q = input.value;
        if (!q) {
            info.textContent = "";
            return;
        }
        var range;
        if (q !== lastQuery) {
            lastQuery = q;
            range = editor.find(q, {caseSensitive: false, wholeWord: false, regExp: false, wrap: true});
        } else {
            range = backwards ? editor.findPrevious({wrap: true}) : editor.findNext({wrap: true});
        }
        showCount(q);
    }

    function open() {
        bar.className = "show";
        var selected = editor.getSelectedText();
        if (selected && selected.indexOf("\n") === -1) input.value = selected;
        input.focus();
        input.select();
        if (input.value) search(false);
        else info.textContent = "";
    }

    function close() {
        bar.className = "";
        lastQuery = "";
        editor.focus();
    }

    input.addEventListener("input", function () {
        lastQuery = "";
        showCount(input.value);
    });

    input.addEventListener("keydown", function (e) {
        if (e.keyCode === 13) {
            e.preventDefault();
            search(e.shiftKey);
        } else if (e.keyCode === 27) {
            e.preventDefault();
            close();
        }
    });

    $("#find-prev").on("click", function () {
        search(true);
    });
    $("#find-next").on("click", function () {
        search(false);
    });
    $("#find-close").on("click", close);

    $(document).on("keydown", function (e) {
        if (e.keyCode === 70 && (e.ctrlKey || e.metaKey) && !e.altKey) {
            e.preventDefault();
            open();
        } else if (e.keyCode === 27 && bar.className === "show") {
            close();
        }
    });
}

/**
 * 菜单栏
 *
 */
$("#doc-select").on("change", function () {
    setSelect(nowDoc($("#doc-select").val()));
});
$("#new").click(function () {
    var i = 0;
    while (isExistsInDocNames("新建文档" + (i == 0 ? "" : "(" + i + ")"))) i++;
    var docname = prompt("请输入新文档名：", "新建文档" + (i == 0 ? "" : "(" + i + ")"));
    if (docname == null) return;
    docname = docname.replace(/\ +/g, "");
    if (newDoc(docname, "")) {
        addSelect(docname);
        setSelect(docname);
    } else {
        alert("文档名：\"" + docname + "\"已被使用，请重新命名。");
    }
    editor.focus();
});
$("#delete").click(function () {
    flush();
    if (nowDoc() === welcomeDocName) {
        alert("本文件为系统文件，不能删除！");
    } else if (confirm("确认删除！")) {
        delDoc(nowDoc());
        delSelect(nowDoc());
        var docnames = getDocNames();
        if (docnames.length) {
            nowDoc(docnames[docnames.length - 1]);
            setSelect(docnames[docnames.length - 1]);
        } else {
            editor.setValue("");
        }
    }
    editor.focus();
});
$("#open").click(function () {
    $("#openFile").click();
    editor.focus();
});
document.body.addEventListener("drop", function (e) {
    e.preventDefault();
    openFile(e.dataTransfer.files[0]);
}, false);
$("#download").click(function () {
    saveFile();
});
$("#import").click(function () {
    importUrlFile();
});
$("#print").click(function () {
    flush();
    var body = getOutBody();
    if (body != null) body.ownerDocument.defaultView.print();
});

function setName(name) {
    return "fr-" + name;
}

function getName(name) {
    name = name.toString();
    if (name.substring(0, 3) === "fr-") return name.substring(3);
    else return null;
}

function newDoc(name, content) {
    if (!isExistsInDocNames(name)) {
        saveDoc(name, content);
        var docnames = getDocNames();
        docnames.push(name);
        localStorage.docnames = docnames;
        return true;
    } else return false;
}

function saveDoc(name, content) {
    localStorage.setItem(setName(name), content);
}

function delDoc(name) {
    localStorage.removeItem(setName(name));
    var docnames = getDocNames();
    docnames.splice($.inArray(name, docnames), 1);
    localStorage.docnames = docnames;
}

function nowDoc(name) {
    if (name != null) localStorage.doc_now = name;
    return localStorage.doc_now;
}

function isExistsInDocNames(docname) {
    if (("," + localStorage.docnames + ",").indexOf(("," + docname + ",")) != -1) return true;
    else return false;
}

function getDocNames() {
    if (!localStorage.docnames) return [];
    return localStorage.docnames.toString().split(",");
}

function addSelect(name) {
    $("#doc-select").append("<option value=" + name + ">" + name + "</option>");
    $("#doc-select").val(name);
}

function setSelect(name) {
    flushSave();
    nowDoc(name);
    $("#doc-select").val(name);
    var content = localStorage.getItem(setName(name));
    if (content == null) content = "";
    docLoaded = true;
    lastSaved = content;
    editor.setValue(content);
}

function delSelect(name) {
    $("#doc-select option[value='" + name + "']").remove();
}

function openFile(file) {
    if (file == undefined) return;
    var reader = new FileReader();
    reader.onload = function () {
        var content = getRealContent(this.result.toString());
        if (content == null) {
            content = this.result;
        }
        if (content.indexOf('�') != -1) {
            if (confirm("文件编码错误，将进行自动修正。")) {
                switchEncode();
                alert("修正完毕，请重新上传！");
                return;
            }
        }
        if (editor.getValue().trim() == '' || confirm("确认导入文档？当前内容将被覆盖!") == true) {
            editor.setValue(content);
        }
    }
    reader.readAsText(file, encodeType);
}

function saveFile() {
    var fileName = prompt("保存为：", nowDoc());
    if (fileName == null) return;
    fileName = fileName.replace(/\ +/g, "");
    flush();
    DownloadText(fileName + ".html", getOutContents());
    editor.focus();
}

function getRealContent(content) {
    var res = content.toString().match(/<!---([\s\S]*?)---->/im);
    if (res != null) return res[0].slice(5, -5);
    return null;
}

function setRealContent(realContent, content) {
    return "<!---" + realContent + "---->\n" + content;
}

function getRealUrl(url) {
    return /\.(md|markdown|html?)$/i.test(url) ? url : url + ".html";
}

function importUrlFile() {
    var url = prompt("文档地址：");
    if (url == null) return;
    url = decodeURI(url.replace(/\ +/g, ""));
    $.ajax({
        type: "GET",
        url: getRealUrl(url),
        success: function (data) {
            var content = getRealContent(data);
            if (content == null) {
                content = data;
            }
            if (editor.getValue().trim() == '' || confirm("确认导入文档？当前内容将被覆盖!") == true) {
                editor.setValue(content);
                editor.focus();
            }
        },
        error: function () {
            alert("地址不存在！");
        }
    });
}

function switchEncode() {
    encodeType = encodeType === "utf-8" ? "gbk" : "utf-8";
}

function getOutContents() {
    var body = getOutBody();
    return setRealContent(editor.getValue(), body == null ? "" : body.parentNode.innerHTML);
}

/**
 * 生成器
 *
 */
// 取得渲染容器的body，元素缓存下来，避免每次渲染都重新查找iframe文档
function getOutBody() {
    if (!outFrame) outFrame = document.getElementById("out");
    if (!outFrame.contentDocument || !outFrame.contentDocument.body) return null;
    if (outBody !== outFrame.contentDocument.body) outBody = outFrame.contentDocument.body;
    return outBody;
}

function render(inString) {
    if (inString === lastRendered) return;
    var body = getOutBody();
    if (body == null) return;
    lastRendered = inString;
    headingShift = computeHeadingShift(marked.lexer(inString));
    body.innerHTML = marked.parse(inString);
    applyIndent();
}

function scheduleRender() {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(function () {
        renderTimer = null;
        render(editor.getValue());
    }, renderDelay);
}

function saveNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (!docLoaded) return;
    var content = editor.getValue();
    if (content === lastSaved) return;
    lastSaved = content;
    saveDoc(nowDoc(), content);
}

function flushSave() {
    saveNow();
}

function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, saveDelay);
}

// 立即完成挂起的渲染与保存（切换/删除文档、下载、打印、关闭页面前调用）
function flush() {
    if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = null;
    }
    render(editor.getValue());
    saveNow();
}

editor.getSession().on("change", function () {
    scheduleRender();
    scheduleSave();
})

/**
 * 初始化
 *
 */
window.onload = function () {
    initIE();
    initParam();
    initStore();
    initBind();
    initDrag();
    initFind();
    initSettings();
}

/**
 * 处理ie的兼容性问题
 */
function initIE() {
    String.prototype.startsWith = String.prototype.startsWith || function (str) {
        var reg = new RegExp("^" + str);
        return reg.test(this);
    }
    String.prototype.endsWith = String.prototype.endsWith || function (str) {
        var reg = new RegExp(str + "$");
        return reg.test(this);
    }
}

function initParam() {
    encodeType = "utf-8";
}

function initStore() {
    if (!localStorage.docnames) {
        $.ajax({
            url: welcomeDocUrl,
            success: function (data) {
                newDoc(welcomeDocName, data);
                nowDoc(welcomeDocName);
            },
            error: function () {
                newDoc(welcomeDocName, welcomeDocContent);
                nowDoc(welcomeDocName);
            },
            complete: function () {
                initSelete();
            }
        });
    } else {
        initSelete();
    }
}

function initSelete() {
    $.each(getDocNames(), function (i, v) {
        if (v != null) $("#doc-select").append("<option value=" + v + ">" + v + "</option>");
    })
    setSelect(nowDoc());
}

function initBind() {
    outFrame = document.getElementById("out");

    $("#openFile").on("change", function () {
        openFile(document.getElementById("openFile").files[0]);
    });

    //监听ctrl+p打印
    function listenCtrlP(e) {
        if (e.keyCode == 80 && (navigator.platform.match("Mac") ? e.metaKey : e.ctrlKey)) {
            e.preventDefault();
            $("#print").click();
        }
    }

    function bindFrame() {
        outFrame.contentWindow.addEventListener('keydown', listenCtrlP);
        // iframe加载（或重载）后重新渲染，避免预览空白
        lastRendered = null;
        render(editor.getValue());
    }

    outFrame.addEventListener("load", bindFrame);
    document.addEventListener('keydown', listenCtrlP);
    bindFrame();

    window.addEventListener("beforeunload", function () {
        flush();
    });
}

function initDrag() {
    //阻止浏览器默认行为
    $(document).on({
        dragleave: function (e) {   //拖离
            e.preventDefault();
        },
        drop: function (e) {        //拖后放
            e.preventDefault();
        },
        dragenter: function (e) {   //拖进
            e.preventDefault();
        },
        dragover: function (e) {    //拖来拖去
            e.preventDefault();
        }
    });
    //监听Ctrl+s事件
    $(document).keydown(function (e) {
        if (e.ctrlKey == true && e.keyCode == 83) {
            saveFile();
            return false; // 返回false就不会保存网页了
        }
    });
}


/**
 * 工具函数
 *
 */
function DownloadText(filename, content) {
    if (document.createElement("a").download != undefined)//谷歌和火狐，使用“a”标签的download属性
    {
        var aLink = document.createElement('a');
        var blob = new Blob([content], {type: "text/html;charset=utf-8"});
        aLink.download = filename;
        aLink.href = URL.createObjectURL(blob);
        aLink.click();
        URL.revokeObjectURL(aLink.href);
    } else//IE
    {
        var Folder = BrowseFolder();
        var fso, tf;
        fso = new ActiveXObject("Scripting.FileSystemObject");//创建文件系统对象
        tf = fso.CreateTextFile(Folder + filename, true);//创建一个文本文件
        tf.write(content);//向文件中写入内容
        tf.Close();
    }
}

function BrowseFolder() {//使用ActiveX控件，选择保存目录
    try {
        var Message = "请选择保存文件夹"; //选择框提示信息
        var Shell = new ActiveXObject("Shell.Application");
        //var Folder = Shell.BrowseForFolder(0, Message, 0x0040, 0x11);//起始目录为：我的电脑
        var Folder = Shell.BrowseForFolder(0, Message, 0); //起始目录为：桌面
        if (Folder != null) {
            Folder = Folder.items(); // 返回 FolderItems 对象
            Folder = Folder.item(); // 返回 Folderitem 对象
            Folder = Folder.Path; // 返回路径
            if (Folder.charAt(Folder.length - 1) != "\\") {
                Folder = Folder + "\\";
            }
            //document.all.savePath.value=Folder;
            return Folder;
        }
    } catch (e) {
        alert(e.message);
    }
}
