import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { DomainError } from "@northgate/validation";
import type { Services } from "../compose.js";
import { helpLang } from "@northgate/platform-portal";
import { authOf, SERVICES, type HttpRequest } from "../http.js";

const text = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v.trim().length === 0 || v.length > 300) throw new DomainError(400, "validation_error", `Invalid request: ${name} must be 1 to 300 characters.`);
  return v.trim();
};

/** The Help hub (D346): the manual from the database, search, and the quick-answer chat. Any signed-in person may read it; it holds no company data. */
@Controller("v1/help")
export class HelpController {
  constructor(@Inject(SERVICES) private readonly s: Services) {}

  @Get("contents")
  async contents(@Query("lang") lang: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { topics: await this.s.help.contents(principal.tenantId, helpLang(lang)) };
  }

  @Get("articles/:key")
  async article(@Param("key") key: string, @Query("lang") lang: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.help.article(principal.tenantId, key, helpLang(lang));
  }

  @Get("search")
  async search(@Query("q") q: string | undefined, @Query("lang") lang: string | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return { hits: await this.s.help.search(principal.tenantId, principal, text(q, "q"), helpLang(lang)) };
  }

  /** POST so the question is never in a URL or a log line. It is not stored. */
  @Post("ask")
  @HttpCode(200)
  async ask(@Body() body: { question?: unknown; lang?: unknown } | undefined, @Req() req: HttpRequest) {
    const { principal } = authOf(req);
    return this.s.help.ask(principal.tenantId, principal, text(body?.question, "question"), helpLang(body?.lang));
  }
}
