import { SaxesAttributeNS, SaxesParser } from 'saxes';

import { LocationObservation, readObservation } from './observation';

const GPX_NAMESPACE = 'http://www.topografix.com/GPX/1/1';
const POINT_PATH = '/gpx/trk/trkseg/trkpt';
const TIME_PATH = `${POINT_PATH}/time`;

const decimal = (value: string | undefined): number | undefined =>
  value !== undefined && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value.trim())
    ? Number(value)
    : undefined;

export const readLocationGpx = (text: string, filename: string): readonly LocationObservation[] => {
  const parser = new SaxesParser({ xmlns: true, fileName: filename });
  // SAX events arrive one at a time. Keep only the current path and unfinished point.
  const mutatingPath: string[] = [];
  const mutatingObservations: LocationObservation[] = [];
  const mutatingPosition = { track: 0, segment: 0, point: 0 };
  let mutatingPoint: { latitude?: number; longitude?: number; time?: string } | undefined;
  const path = () => '/' + mutatingPath.join('/');
  const locator = () =>
    `${filename}, track ${mutatingPosition.track}, segment ${mutatingPosition.segment}, point ${mutatingPosition.point}`;

  parser.on('doctype', () => {
    throw new Error(`${filename}: GPX DTDs are unsupported.`);
  });
  parser.on('opentag', (tag) => {
    mutatingPath.push(tag.uri === GPX_NAMESPACE ? tag.local : '*');
    const current = path();
    const attributes: Readonly<Partial<Record<string, SaxesAttributeNS>>> = tag.attributes;
    if (mutatingPath.length === 1 && (current !== '/gpx' || attributes.version?.value !== '1.1')) {
      throw new Error(`${filename}: expected a GPX 1.1 document.`);
    }
    if (current === '/gpx/wpt' || current === '/gpx/rte') {
      throw new Error(`${filename}: export timestamped GPX tracks to import location history.`);
    }
    if (current === '/gpx/trk') {
      mutatingPosition.track++;
      mutatingPosition.segment = 0;
    }
    if (current === '/gpx/trk/trkseg') {
      mutatingPosition.segment++;
      mutatingPosition.point = 0;
    }
    if (tag.uri === GPX_NAMESPACE && tag.local === 'trkpt' && current !== POINT_PATH) {
      throw new Error(`${filename}: trkpt must be inside a track segment.`);
    }
    if (current === POINT_PATH) {
      mutatingPosition.point++;
      mutatingPoint = {
        latitude: decimal(attributes.lat?.value),
        longitude: decimal(attributes.lon?.value),
      };
    }
    if (current === TIME_PATH && mutatingPoint) {
      if (mutatingPoint.time !== undefined)
        throw new Error(`${locator()}: duplicate time element.`);
      mutatingPoint.time = '';
    }
  });
  const appendTime = (content: string) => {
    if (path() === TIME_PATH && mutatingPoint?.time !== undefined) mutatingPoint.time += content;
  };
  parser.on('text', appendTime);
  parser.on('cdata', appendTime);
  parser.on('closetag', () => {
    if (path() === POINT_PATH && mutatingPoint) {
      mutatingObservations.push(
        readObservation(
          mutatingPoint.latitude,
          mutatingPoint.longitude,
          mutatingPoint.time?.trim(),
          locator()
        )
      );
      mutatingPoint = undefined;
    }
    mutatingPath.pop();
  });
  parser.write(text).close();
  return mutatingObservations;
};
