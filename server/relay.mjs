// The keeper's link to the public page. This computer only calls out: it brings the news and takes
// the waiting jobs along. So it needs no open door to the internet, and the page stays up when this
// computer sleeps.
export class PublicPage {
  constructor({ url, key, fetch, round, log }) {
    if (!key) throw new Error('HATFUL_PUBLIC_KEY is not set');
    Object.assign(this, { url: url.replace(/\/$/, ''), key, fetch, round, log, answers: [], sent: '', fast: 0 });
  }

  start() { this.loop(); }

  async loop() {
    try { await this.visit(); } catch (e) { this.log('public page:', e.message); }
    // After a job the next visit comes soon, because a visitor waits for the answer.
    setTimeout(() => this.loop(), Date.now() < this.fast ? 4000 : 12000);
  }

  async visit() {
    const view = this.round.view();
    const { updatedAt, chainTime, ...rest } = view;
    const mark = JSON.stringify(rest);
    const answers = this.answers.splice(0);
    let res;
    try {
      res = await this.fetch(this.url + '/keeper', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + this.key },
        body: JSON.stringify({ view: mark === this.sent ? null : view, updatedAt, chainTime, answers }),
      });
      if (!res.ok) throw new Error(`the public page answered ${res.status}`);
    } catch (e) {
      this.answers.unshift(...answers); // bring them along next time
      throw e;
    }
    this.sent = mark;
    const { jobs } = await res.json();
    for (const job of jobs) {
      this.fast = Date.now() + 120000;
      this.round.run(job.kind, job.args)
        .then((answer) => ({ id: job.id, ok: true, answer }), (e) => ({ id: job.id, ok: false, answer: { error: e.shortMessage || e.message } }))
        .then((a) => { this.answers.push(a); return this.visit(); })
        .catch((e) => this.log('public page:', e.message));
    }
  }
}
