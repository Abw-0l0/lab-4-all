/**
 * cytoscape-dagre ships no types. It registers a `dagre` layout on the
 * Cytoscape instance it is given; that is the whole surface we use.
 */
declare module 'cytoscape-dagre' {
  import type cytoscape from 'cytoscape';
  const extension: cytoscape.Ext;
  export default extension;
}
