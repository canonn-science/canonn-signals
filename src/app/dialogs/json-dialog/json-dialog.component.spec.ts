import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';

import { JsonDialogComponent, JsonDialogData } from './json-dialog.component';
import { SystemBody, CanonnBiostatsBody } from '../../home/home.component';

function makeBody(data: Partial<CanonnBiostatsBody>, parent: SystemBody | null = null): SystemBody {
  return {
    bodyData: { bodyId: 1, id64: 1n, name: 'Test Body', subType: '', type: 'Planet', ...data } as CanonnBiostatsBody,
    subBodies: [],
    parent,
  };
}

function setup(data: JsonDialogData): ComponentFixture<JsonDialogComponent> {
  TestBed.configureTestingModule({
    imports: [JsonDialogComponent],
    providers: [provideZonelessChangeDetection(), { provide: MAT_DIALOG_DATA, useValue: data }],
  });
  const fixture = TestBed.createComponent(JsonDialogComponent);
  fixture.detectChanges();
  return fixture;
}

describe('JsonDialogComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('formats the body JSON and renders the bodyId in the EDGalaxy link', () => {
    const fixture = setup({ body: makeBody({ subType: 'Rocky body', bodyId: 3 }), edGalaxyData: null, now: 0 });
    const c = fixture.componentInstance;
    expect(c.formattedBodyJson).toContain('"subType": "Rocky body"');
    expect(c.edGalaxyHref).toBe('https://edgalaxydata.space/eddn-lookup-v2/bodies/1/3');
  });

  it('falls back to the parent bodyId for a ring with no own id', () => {
    const parent = makeBody({ bodyId: 7 });
    const fixture = setup({ body: makeBody({ bodyId: -1, type: 'Ring' }, parent), edGalaxyData: null, now: 0 });
    expect(fixture.componentInstance.edGalaxyHref).toMatch(/\/bodies\/1\/7$/);
  });

  it('looks up by the system address rather than the name or body id64', () => {
    const fixture = setup({
      body: makeBody({ bodyId: 3, id64: (3n << 55n) | 10477373803n }),
      edGalaxyData: { PGName: 'Wregoe AC-D d12-0', SystemAddress: 10477373803n, Name: 'Sol' },
      now: 0,
    });
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('a.edgalaxy-link');
    expect(link.getAttribute('href')).toBe('https://edgalaxydata.space/eddn-lookup-v2/bodies/10477373803/3');
  });

  it('derives the system address from the body id64 when there is no system data', () => {
    const fixture = setup({ body: makeBody({ bodyId: 3, id64: (3n << 55n) | 10477373803n }), edGalaxyData: null, now: 0 });
    expect(fixture.componentInstance.edGalaxyHref).toMatch(/\/bodies\/10477373803\/3$/);
  });

  it('flashes the copied state when copying succeeds', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const fixture = setup({ body: makeBody({}), edGalaxyData: null, now: 0 });
    fixture.componentInstance.copyBodyJson();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalled();
    expect(fixture.componentInstance.bodyJsonCopied()).toBe(true);
  });
});
