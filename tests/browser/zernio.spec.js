import {test, expect} from '@playwright/test';

// Provider-hosted screens are simulated; never sign in to a real account in CI.
for (const blocked of [false,true]) test(`Zernio sign-in to first import (${blocked?'same-tab fallback':'popup'})`,async({page,context,baseURL})=>{
  let ready=false,linked=false,starts=0,connects=0;
  const brand={id:'brand-a',name:'Test studio',accounts:[]};
  await context.route('**/api/workspace',route=>route.fulfill({json:{viewer:'Owner',zernioReady:ready,configured:{},brands:[{...brand,accounts:linked?[{
    id:'new-ig',platform:'instagram',name:'Studio account',lastSync:'2026-12-03',reportingEnd:'2026-12-02',
    days:Array.from({length:30},(_,i)=>({date:new Date(Date.UTC(2026,10,3+i)).toISOString().slice(0,10),value:12})),posts:[]
  }]:[]}]}}));
  await context.route('**/api/zernio/auth/start',route=>{
    expect(route.request().postDataJSON()).toEqual({brandId:brand.id,platform:'instagram'});
    starts++;return route.fulfill({json:{url:'https://zernio.test/consent'}});
  });
  await context.route('https://zernio.test/consent',route=>{
    ready=true;return route.fulfill({contentType:'text/html',body:`<a href="${baseURL}/api/zernio/auth/callback?code=test">Authorize Signalnote</a>`});
  });
  await context.route('**/api/zernio/auth/callback?code=test',route=>{
    // Use a fresh navigation so Playwright can intercept the external page.
    // The router journey test verifies the actual 303 and Location header.
    connects++;return route.fulfill({contentType:'text/html',body:`<script>location.replace('https://www.instagram.com/oauth/authorize')</script>`});
  });
  await context.route('https://www.instagram.com/oauth/authorize',route=>{
    linked=true;return route.fulfill({contentType:'text/html',body:`<a href="${baseURL}/?brand=${brand.id}&connected=1#connections">Finish connecting</a>`});
  });
  if(blocked)await page.addInitScript(()=>window.open=()=>null);
  await page.goto('/?link=instagram#connections');
  const opened=blocked?Promise.resolve(page):context.waitForEvent('page');
  await page.getByRole('button',{name:'Sign in with Zernio'}).click();
  const providerPage=await opened;
  await providerPage.getByRole('link',{name:'Authorize Signalnote'}).click();
  await providerPage.getByRole('link',{name:'Finish connecting'}).click();
  await expect(page.getByText('Studio account',{exact:false}).first()).toBeVisible();
  await page.getByRole('link',{name:'Overview',exact:true}).click();
  await expect(page.getByRole('button',{name:/Instagram.*360/})).toBeVisible();
  expect([starts,connects]).toEqual([1,1]);
});

test('free workspace can pick a prelinked Instagram instead of upgrading',async({page,context})=>{
  let imported=false;
  const brand={id:'brand-a',name:'Test studio'};
  await context.route('**/api/workspace',route=>route.fulfill({json:{viewer:'Owner',zernioReady:true,configured:{},brands:[{...brand,accounts:imported?[{
    id:'import-ig',platform:'instagram',name:'Existing account',days:[],posts:[],importedPreexisting:true,managed:true
  }]:[]}]}}));
  await context.route('**/api/connect',route=>route.fulfill({status:402,json:{error:'Zernio requires billing for this API action.'}}));
  await context.route('**/api/zernio/import/options',route=>route.fulfill({json:{accounts:[{id:'acct',profileId:'profile',name:'Existing account'}]}}));
  await context.route('**/api/zernio/import',route=>{
    expect(route.request().postDataJSON()).toEqual({brandId:brand.id,platform:'instagram',accountId:'acct',profileId:'profile'});
    imported=true;return route.fulfill({json:{id:'import-ig',brandId:brand.id}});
  });
  await page.goto('/?link=instagram#connections');
  await page.getByRole('button',{name:'Continue to Instagram'}).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('billing');
  await page.getByRole('button',{name:'Find accounts linked in Zernio'}).click();
  await page.getByRole('button',{name:'Import Existing account'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Existing account',{exact:false}).first()).toBeVisible();
});
