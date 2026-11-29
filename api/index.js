import { app } from '../server/app.mjs';

const routes = {
  project:'/api/project', validate:'/api/validate', session:'/api/session', download:'/api/download', mcp:'/mcp',
};

export default function handler(request,response) {
  const url = new URL(request.url,'https://assetstudio.invalid');
  const route = url.searchParams.get('_route');
  if (route && Object.hasOwn(routes,route)) {
    url.searchParams.delete('_route');
    request.url = routes[route] + url.search;
  }
  return app(request,response);
}
