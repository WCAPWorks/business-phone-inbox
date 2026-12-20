"""Regenerate local and Pages notices from authoritative repository files."""
from pathlib import Path
from html import escape
import re

root = Path(__file__).resolve().parents[1]
site = root / "website"
base = 'https://wcapworks.github.io/business-phone-inbox/'
docs = dict(disclaimer=('Safety, costs and your responsibilities','DISCLAIMER.md'),
            privacy=('Privacy','PRIVACY.md'), security=('Security','SECURITY.md'),
            support=('Help and updates','SUPPORT.md'), trademarks=('Names and logos','TRADEMARKS.md'),
            attribution=('Third-party notices','THIRD_PARTY_NOTICES.md'),
            notice=('Credits','NOTICE'), license=('Apache License 2.0','LICENSE'))
style = """
*{box-sizing:border-box}body{margin:0;background:#f5f9f7;color:#122720;font:17px/1.65 system-ui,sans-serif}
header,main,footer{max-width:820px;margin:auto;padding:24px}header,footer{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
header{border-bottom:1px solid #cadbd4;font-size:16px;font-weight:700}header a{text-decoration:none}img{vertical-align:middle;margin-right:8px}
main{padding-block:clamp(36px,7vw,80px);overflow-wrap:anywhere}h1,h2,h3{line-height:1.14;letter-spacing:-.035em;text-wrap:balance}
h1{font-size:clamp(36px,6vw,58px);margin:14px 0 24px}h2{margin-top:2em}a,small{color:#086248}a{text-underline-offset:.2em}
nav{margin:32px 0 0}main p{margin:0 0 1em}main>:last-child{margin-bottom:0}nav a{display:flex;justify-content:space-between;border-bottom:1px solid #cadbd4;padding:16px 0;text-decoration:none;font-weight:600}
nav a:after{content:"↗"}a:hover{text-decoration:underline}:focus-visible{outline:3px solid #087459;outline-offset:4px}
pre{white-space:pre-wrap;font:15px/1.65 ui-monospace,monospace}footer{border-top:1px solid #cadbd4;font-size:15px}
section{border-top:1px solid #cadbd4;margin-top:48px;scroll-margin:24px}li{margin-block:10px}
"""
def render(key, local=False):
    name,file=docs[key]
    text=(root/file).read_text()
    if not file.endswith('.md'):
        return '<pre>'+escape(text)+'</pre>'
    text, _, license_text = text.partition("```text\n")
    out=[]
    def link(match):
        label, href = match.groups()
        for slug, (_, path) in docs.items():
            if href == path:
                href = '#' + slug if local else slug + '.html'
                break
        else:
            if not href.startswith('https://'):
                href = 'https://github.com/WCAPWorks/business-phone-inbox/blob/v1.2.0/' + href
        return f'<a href="{href}">{label}</a>'
    for line in text.splitlines():
        if not line.strip() or line.startswith('# '): continue
        if line.startswith('Business Phone Inbox v1.2.0 • Effective') or line.startswith('Business Phone Inbox v1.1.1 • Effective'):
            if 'Notice ' not in line: continue
            line = 'Notice ' + line.split('Notice ')[1]
        line=escape(line)
        line=re.sub(r'\[([^]]+)\]\(([^)]+)\)', link, line)
        line=re.sub(r'\*\*(.+?)\*\*',r'<strong>\1</strong>',line)
        line=line.replace(chr(96),'')
        if line.startswith('| ---'): continue
        if line.startswith('|'): line=' • '.join(x.strip() for x in line.strip('|').split('|'))
        tag='h3' if line.startswith('##') else 'p'
        out.append(f'<{tag}>{line.lstrip("# ").removeprefix("- ")}</{tag}>')
    if license_text:
        out.append('<pre>'+escape(license_text.split('```')[0])+'</pre>')
    return ''.join(out).replace('<h3>', '<h2>').replace('</h3>', '</h2>')

def page(key,local=False):
    name=docs[key][0] if key else 'Legal &amp; About'
    filename=(key or 'legal')+'.html'
    home='/' if local else './'
    icon='/favicon.svg' if local else 'assets/favicon.svg'
    canonical='' if local else f'<link rel="canonical" href="{base}{filename}">'
    centre='#top' if local else 'legal.html'
    content=render(key) if key else """<p>WCAP Works Inc. publishes Business Phone Inbox under Apache 2.0. The software is free. The business running it pays for hosting and phone service.</p><p><strong>Do not use this app for emergency calls.</strong> Keep a separate phone available.</p><nav aria-label="Policies">"""
    if not key:
        for slug,(title,_) in docs.items():
            url='#'+slug if local else slug+'.html'
            content+=f'<a href="{url}">{title}</a>'
        content+='</nav>'
        if local:
            for slug,(title,_) in docs.items():
                body=render(slug, True).replace('<h2>','<h3>').replace('</h2>','</h3>')
                content+=f'<section id="{slug}"><h2>{title}</h2>{body}<a href="#top">Back to contents</a></section>'
    target=root/'public' if local else site
    robots='<meta name="robots" content="noindex, nofollow">' if local else ''
    (target/filename).write_text(f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
{robots}{canonical}<link rel="icon" href="{icon}"><title>{name} | Business Phone Inbox</title><style>{style}</style>
<body id="top"><header><a href="{home}"><img width="30" height="30" alt="" src="{icon}">Business Phone Inbox</a><a href="{centre}">Legal &amp; About</a></header>
<main><small>v1.2.0 · Effective 20 December 2026</small><h1>{name}</h1>{content}</main>
<footer>WCAP Works Inc.<a href="{centre}">All policies</a><a href="{home}">Home</a></footer></body></html>""")
page(None,True)
page(None)
for key in docs: page(key)
(site/'sitemap.xml').write_text('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+''.join(f'<url><loc>{base}{path}</loc></url>\n' for path in ['', 'legal.html']+[k+'.html' for k in docs])+'</urlset>\n')
