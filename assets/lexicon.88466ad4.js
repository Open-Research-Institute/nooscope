import{i as x}from"./theme.4bca459d.js";x();const p=document.getElementById("empty-state"),i=document.getElementById("status-area"),u=document.getElementById("lexicon-content"),g=document.getElementById("load-file-input");function r(e){return String(e).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}function c(e,t=!1){i.textContent=e,i.className=`text-xs mb-4 ${t?"text-[var(--err-ink)]":"text-[var(--muted)]"}`}function m(e,t){var n,a;return(a=(n=e.find(s=>s.id===t))==null?void 0:n.label)!=null?a:`#${t}`}function y(e,t){return`
        <section class="ns-card space-y-3">
            <h2 class="text-base font-semibold text-[var(--text)]">Sources</h2>
            <div class="overflow-x-auto">
                <table class="ns-table">
                    <thead>
                        <tr>
                            <th>Source</th>
                            <th>From</th>
                            <th class="num">Words</th>
                            <th class="num">Unique</th>
                            <th class="num">Variety</th>
                        </tr>
                    </thead>
                    <tbody>${e.map(a=>{var d;const s=t.find(b=>b.sourceId===a.id),o=s!=null&&s.insufficientData?'<span class="text-[var(--muted)]">too few words</span>':r((d=s==null?void 0:s.rangeScore)!=null?d:"\u2014");return`
            <tr>
                <td class="font-medium text-[var(--text)]">${r(a.label)}</td>
                <td class="text-[var(--muted)]">${r(a.collector)}</td>
                <td class="num">${r(a.tokenCount)}</td>
                <td class="num">${r(a.vocabSize)}</td>
                <td class="num font-semibold text-[var(--text)]">${o}</td>
            </tr>`}).join("")}</tbody>
                </table>
            </div>
        </section>`}function $(e,t){return t.length===0?"":`
        <section class="ns-card space-y-3">
            <div>
                <h2 class="text-base font-semibold text-[var(--text)]">Shared vocabulary</h2>
                <p class="text-xs text-[var(--muted)]">0 means no overlap, 1 means identical word usage.</p>
            </div>
            <div class="overflow-x-auto">
                <table class="ns-table">
                    <thead>
                        <tr>
                            <th>Source A</th>
                            <th>Source B</th>
                            <th class="num">Overlap</th>
                        </tr>
                    </thead>
                    <tbody>${t.slice().sort((a,s)=>s.score-a.score).map(a=>`
            <tr>
                <td class="font-medium text-[var(--text)]">${r(m(e,a.a))}</td>
                <td class="font-medium text-[var(--text)]">${r(m(e,a.b))}</td>
                <td class="num font-semibold text-[var(--text)]">${r(a.score)}</td>
            </tr>`).join("")}</tbody>
                </table>
            </div>
        </section>`}function l(e,t,n=25){const a=t.slice(0,n).map(s=>`
        <tr>
            <td class="text-[var(--text)]">${r(s.ngram)}</td>
            <td class="num">${r(s.count)}</td>
            <td class="num text-[var(--muted)]">${r(s.per1k)}</td>
        </tr>`).join("");return`
        <div class="rounded-xl border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
            <div class="px-3 py-2 border-b border-[var(--border)] text-xs font-medium text-[var(--muted)]">
                ${r(e)}
            </div>
            <table class="ns-table text-xs">
                <thead>
                    <tr>
                        <th>Phrase</th>
                        <th class="num">Count</th>
                        <th class="num">Per 1k</th>
                    </tr>
                </thead>
                <tbody>${a||'<tr><td class="text-[var(--muted)]" colspan="3">No data</td></tr>'}</tbody>
            </table>
        </div>`}function w(e,t){const n=a=>{var s,o;return(o=(s=t.find(d=>d.sourceId===e.id&&d.n===a))==null?void 0:s.top)!=null?o:[]};return`
        <section class="ns-card space-y-4">
            <h2 class="text-base font-semibold text-[var(--text)]">${r(e.label)}</h2>
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                ${l("Top words",n(1))}
                ${l("2-word phrases",n(2))}
                ${l("3-word phrases",n(3))}
            </div>
        </section>`}function S(e){const{sources:t=[],range:n=[],overlap:a=[],ngrams:s=[]}=e;u.innerHTML=[y(t,n),$(t,a),...t.map(o=>w(o,s))].join(""),p.classList.add("hidden"),u.classList.remove("hidden")}function v(e){try{S(e),c("")}catch(t){c(`Could not read file: ${t.message}`,!0)}}async function f(e){try{v(JSON.parse(await e.text()))}catch(t){c(`Could not open "${e.name}": ${t.message}`,!0)}}async function L(e){c("Loading...");try{const t=await fetch(e);if(!t.ok)throw new Error(`HTTP ${t.status}`);v(await t.json())}catch(t){c(`Could not load "${e}": ${t.message}`,!0)}}g.addEventListener("change",e=>{const t=e.target.files[0];t&&f(t),e.target.value=null});["dragenter","dragover"].forEach(e=>{document.body.addEventListener(e,t=>{t.dataTransfer.types.includes("Files")&&t.preventDefault()})});document.body.addEventListener("drop",e=>{e.preventDefault();const t=e.dataTransfer.files[0];t&&f(t)});const h=new URLSearchParams(window.location.search).get("data");h&&L(h);
